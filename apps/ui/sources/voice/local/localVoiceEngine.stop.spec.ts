import { readLocalConversationVoiceSettings, readLocalDirectVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { describe, expect, it, vi } from 'vitest';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createDeferred, waitForTestEvent } from '@/dev/testkit';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import {
  ExecutionRunTurnStreamReadRequestSchema,
  ExecutionRunTurnStreamReadResponseSchema,
  ExecutionRunTurnStreamStartV2RequestSchema,
} from '@happier-dev/protocol/execution/runs/streaming';
import { runtimeFailureDiagnosticLocalId, SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import {
  localVoiceAgentRpc,
  machineRpcWithServerScope,
  emitSpeechRecEvent,
  expoSpeechSpeak,
  expoSpeechStop,
  fileDelete,
  getStorage,
  loadLocalVoiceEngineWithCompatState,
  localVoicePendingEnqueue,
  localVoiceSpeechTranscription,
  localVoiceSpeechOutputBoundary,
  publishLocalVoiceSubmittedUserMessage,
  publishLocalVoiceAssistantMessage,
  acknowledgeLocalVoicePendingEnqueue,
  registerLocalVoiceEngineHarnessHooks,
  LOCAL_VOICE_STT_PACK_ID,
  sherpaStreamingFinish,
  speechRecStart,
  speechRecStop,
  sessionRpcWithServerScope,
  setLocalVoiceHttpResponder,
  waitForLocalVoiceBoundaryEvent,
} from './localVoiceEngine.testHarness';

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('local voice engine stop', () => {
  registerLocalVoiceEngineHarnessHooks();

  it.each(['control', 'voice'] as const)('completes public Start, a captured Agent turn and End by %s, releasing the Run and microphone', async end => {
    const storage = await getStorage();
    const voice = storage.getState().settings.voice;
    const local = readLocalConversationVoiceSettings(voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
      providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
        ...local, conversationMode: 'agent', handsFree: { ...local.handsFree, enabled: false },
        agent: { ...local.agent, prewarmOnConnect: false,
          transcript: { ...local.agent.transcript, persistenceMode: 'persistent' } },
        stt: { ...local.stt, provider: 'device' },
        tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
      } } },
    } } });
    speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
    await loadLocalVoiceEngineWithCompatState();
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
    const { voiceCaptureAdmissionController } = await import('@/voice/runtime/input/VoiceCaptureAdmissionController');
    const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    localVoicePendingEnqueue.mockImplementationOnce(async request => {
      await publishLocalVoiceSubmittedUserMessage(request);
      return acknowledgeLocalVoicePendingEnqueue(request);
    });
    const respond = sessionRpcWithServerScope.getMockImplementation();
    if (!respond) throw new Error('Missing external daemon Socket responder');
    let replyPublished = false;
    let voiceEndReply: 'none' | 'pending' | 'sent' = 'none';
    // The external daemon publishes its reply through Home's Socket/HTTP
    // boundary; Sync, projection and rendered message state stay real.
    sessionRpcWithServerScope.mockImplementation(async request => {
      const result = await respond(request);
      if (voiceEndReply !== 'none' && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        const { streamId } = ExecutionRunTurnStreamReadResponseSchema.parse(result);
        const events = voiceEndReply === 'pending' ? [
          { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0,
            effectId: 'close-the-call', action: { t: 'endVoiceCall', args: {} } } },
          { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 1, text: '' } },
        ] : [{ t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 0, text: '' } }];
        voiceEndReply = 'sent';
        return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, events, nextCursor: events.length, done: true });
      }
      if (!replyPublished && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
        const done = ExecutionRunTurnStreamReadResponseSchema.parse(result).events.find(event => event.t === 'done');
        if (done?.t === 'done') {
          replyPublished = true;
          await publishLocalVoiceAssistantMessage({ sessionId: request.sessionId, id: 'native-voice-answer', text: done.assistantText });
        }
      }
      return result;
    });
    const lifecycle = createVoiceSessionLifecycleController();
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    try {
      expect(await executeVoiceConversationAction('ui.voice_global.start', {
        target: { kind: 'session', sessionAddress: target }, expectedAttempt: null,
      }, { navigate() {} })).toMatchObject({ status: 'completed' });
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true });
      emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Read the project instructions.', confidence: 0.9 }] });
      expect(await executeVoiceConversationAction('ui.voice_global.turn_control', {
        expectedAttempt: getVoiceSessionPresentedAttemptId(), control: 'commit_input',
      }, { navigate() {} })).toMatchObject({ status: 'completed' });
      expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Daemon reply']);
      expect(localVoiceAgentRpc.readRetainedRun()).toMatchObject({ status: 'running', intent: 'voice_agent' });
      const binding = voiceSessionBindingStore.getState().list().find(item => item.controlSessionId === VOICE_AGENT_GLOBAL_SESSION_ID);
      if (!binding) throw new Error('Start did not publish the conversation binding');
      const messages = readStoredSessionMessages(storage.getState(), binding.conversationSessionId);
      expect(messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'user-text', text: 'Read the project instructions.' }),
        expect.objectContaining({ kind: 'agent-text', text: 'Daemon reply' }),
      ]));
      if (end === 'voice') {
        const { getVoiceActionFunctionTools } = await import('@happier-dev/protocol/voice/actions');
        expect(getVoiceActionFunctionTools().some(tool => tool.name === 'endVoiceCall')).toBe(true);
        voiceEndReply = 'pending';
        expect(lifecycle.getSnapshot().canCommitInput).toBe(true);
        const stoppedBeforeEnd = speechRecStop.mock.calls.length;
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: "That's all, bye.", confidence: 0.9 }] });
        await lifecycle.commitInput(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(speechRecStop.mock.calls.length).toBeGreaterThan(stoppedBeforeEnd);
      } else {
        expect(await executeVoiceConversationAction('ui.voice_global.end', {
          expectedAttempt: getVoiceSessionPresentedAttemptId(),
        }, { navigate() {} })).toMatchObject({ status: 'completed' });
      }
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
      expect(lifecycle.getSnapshot().errorMessage).toBeUndefined();
      expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
      expect(localVoiceAgentRpc.readRetainedRun()).toBeNull();
      const dictation = voiceCaptureAdmissionController.acquire('dictation');
      expect(dictation.status).toBe('acquired');
      if (dictation.status === 'acquired') dictation.lease.release();
    } finally {
      await lifecycle.dispose();
      unsubscribe();
    }
  });

  it('refuses a second public commit while Thinking and Cancel reply keeps the conversation connected', async () => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'direct_session',
          tts: { ...local.tts, autoSpeakReplies: false },
        } },
      },
    } } });
    localVoiceSpeechTranscription.mockResolvedValueOnce('Read the project instructions.');
    // Hold the pending-message HTTP acknowledgement so Thinking lasts until Cancel; otherwise the turn can finish first.
    const acknowledgeEnqueue = createDeferred<void>();
    const enqueue = localVoicePendingEnqueue.getMockImplementation();
    if (!enqueue) throw new Error('Missing pending-message HTTP boundary');
    localVoicePendingEnqueue.mockImplementationOnce(async (...args) => {
      await acknowledgeEnqueue.promise;
      return await enqueue(...args);
    });
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    try {
      await lifecycle.toggle(target);
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true });
      const expectedAttempt = getVoiceSessionPresentedAttemptId();
      const submitted = executeVoiceConversationAction('ui.voice_global.turn_control', {
        expectedAttempt, control: 'commit_input',
      }, { navigate() {} });
      await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot, snapshot => snapshot.mode === 'thinking');
      const refused = await executeVoiceConversationAction('ui.voice_global.turn_control', {
        expectedAttempt, control: 'commit_input',
      }, { navigate() {} });
      expect(refused).toMatchObject({ status: 'unavailable', code: 'voice_commit_unavailable', voice: { mode: 'thinking', canCommitInput: false } });
      const { resolveVoiceCompactLine } = await import('@/components/voice/presence/resolveVoicePresenceCaption');
      const { t } = await import('@/text');
      const thinking = refused.voice;
      expect(resolveVoiceCompactLine({
        live: thinking.status === 'connected', muted: thinking.muted,
        surfaceState: thinking.mode, canCommitInput: thinking.canCommitInput, captionLabel: '',
      }, 'Earlier reply.')).toEqual({ kind: 'caption', text: t('voicePresence.captions.thinkingInputUnavailable') });
      const cancelling = executeVoiceConversationAction('ui.voice_global.turn_control', {
        expectedAttempt, control: 'cancel',
      }, { navigate() {} });
      // Cancel leaves Thinking and the admitted submission continues.
      await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot, snapshot => snapshot.mode !== 'thinking');
      acknowledgeEnqueue.resolve();
      expect(await cancelling).toMatchObject({ status: 'completed' });
      await submitted;
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'idle' });
    } finally {
      acknowledgeEnqueue.resolve();
      await lifecycle.stop(target.sessionId);
      unsubscribe();
    }
  });

  it('reopens Local input after Cancel reply while the admitted Session send still awaits Home', async () => {
    const storage = await getStorage();
    const voice = storage.getState().settings.voice;
    const local = readLocalConversationVoiceSettings(voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...voice, providerId: 'local_conversation', welcome: { ...voice.welcome, enabled: false },
      providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
        ...local, conversationMode: 'agent', handsFree: { ...local.handsFree, enabled: false },
        agent: { ...local.agent, prewarmOnConnect: false,
          transcript: { ...local.agent.transcript, persistenceMode: 'persistent' } },
        stt: { ...local.stt, provider: 'device' }, tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
      } } },
    } } });
    speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
    await loadLocalVoiceEngineWithCompatState();
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    const reachedHome = createDeferred<void>();
    const acknowledgeHome = createDeferred<void>();
    const reachedWeather = createDeferred<void>();
    const answerWeather = createDeferred<void>();
    const enqueue = localVoicePendingEnqueue.getMockImplementation();
    const respond = sessionRpcWithServerScope.getMockImplementation();
    if (!enqueue || !respond) throw new Error('Missing external Home or Daemon fixture');
    localVoicePendingEnqueue.mockImplementation(async request => {
      if (request.sessionId !== 's1') return enqueue(request);
      reachedHome.resolve();
      await acknowledgeHome.promise;
      return acknowledgeLocalVoicePendingEnqueue(request);
    });
    const modelInputs: string[] = [];
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
        modelInputs.push(ExecutionRunTurnStreamStartV2RequestSchema.parse(request.payload).message);
        return { streamId: `local-turn-${modelInputs.length}` };
      }
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) return respond(request);
      const { streamId } = ExecutionRunTurnStreamReadRequestSchema.parse(request.payload);
      if (streamId === 'local-turn-2') {
        reachedWeather.resolve();
        await answerWeather.promise;
      }
      const answer = streamId === 'local-turn-2' ? 'It is sunny.' : 'The build request was queued.';
      const events = streamId === 'local-turn-1' ? [
        { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: streamId, seq: 0,
          effectId: 'held-send', action: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Check the build.', reply: 'none' } } } },
        { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 1, text: '' } },
      ] : [{ t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: streamId, seq: 0, text: answer } }];
      return ExecutionRunTurnStreamReadResponseSchema.parse({ streamId, events, nextCursor: events.length, done: true });
    });
    const lifecycle = createVoiceSessionLifecycleController();
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    let running: Promise<unknown> | undefined;
    let cancelling: Promise<unknown> | undefined;
    let weather: Promise<unknown> | undefined;
    try {
      await lifecycle.toggle(target);
      const { canCommitInput } = lifecycle.getSnapshot();
      expect(canCommitInput).toBe(true);
      const expectedAttempt = getVoiceSessionPresentedAttemptId();
      const control = (control: 'commit_input' | 'cancel') => executeVoiceConversationAction('ui.voice_global.turn_control', {
        expectedAttempt, control,
      }, { navigate() {} });
      emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Tell this Session to check the build.', confidence: 0.9 }] });
      running = control('commit_input');
      await reachedHome.promise;
      cancelling = control('cancel');
      await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true }));
      expect(await cancelling).toMatchObject({ status: 'completed' });

      emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'What is the weather like?', confidence: 0.9 }] });
      weather = control('commit_input');
      await reachedWeather.promise;
      acknowledgeHome.resolve();
      await running;
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'thinking' });
      expect(expoSpeechSpeak).not.toHaveBeenCalled();
      answerWeather.resolve();
      expect(await weather).toMatchObject({ status: 'completed' });

      emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Was the build request sent?', confidence: 0.9 }] });
      expect(await control('commit_input')).toMatchObject({ status: 'completed' });
      expect(modelInputs).toHaveLength(3);
      expect(modelInputs[1]).toContain('What is the weather like?');
      expect(modelInputs[2]).toContain('Was the build request sent?');
      expect(modelInputs[2]).not.toContain('"interruptedEffectId"');
      expect(modelInputs[2]?.match(/"status":"accepted"/g)).toHaveLength(1);
      expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['It is sunny.', 'The build request was queued.']);
      expect(localVoicePendingEnqueue.mock.calls.filter(([request]) => request.sessionId === 's1')).toHaveLength(1);
    } finally {
      acknowledgeHome.resolve();
      answerWeather.resolve();
      await Promise.allSettled([running, cancelling, weather]);
      await lifecycle.dispose();
      unsubscribe();
    }
  });

  it.each(['terminal_run', 'inactive_terminal_carrier', 'inactive_carrier', 'unreachable', 'running',
    'terminal_with_duplicate', 'terminal_inventory_unreachable', 'sweep_terminal_member', 'unreachable_with_duplicate'] as const)('completes public End locally after target_unavailable and allows recovery (%s)', async (targetState) => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      welcome: { ...storage.getState().settings.voice.welcome, enabled: false },
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
          agent: { ...local.agent, prewarmOnConnect: false },
          tts: { ...local.tts, autoSpeakReplies: false },
        } },
      },
    } } });
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
    const { readPersistedVoiceConversationRuntimeState } = await import('@/voice/binding/voiceConversationBindingPersistence');
    const { readVoiceAgentRunMetadataFromSession } = await import('@/voice/persistence/voiceAgentRunMetadata');
    const { sessionRpcWithServerScope, localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    const { createRetainedVoiceAgentRpcBoundary } = await import('@/dev/testkit/harness/voiceAgentRpcBoundary');
    const responder = sessionRpcWithServerScope.getMockImplementation()!;
    const freshDaemon = await createRetainedVoiceAgentRpcBoundary({ runId: 'after-unavailable-end',
      handleOtherRpc: (method, payload) => responder({ sessionId: 's1', serverId: localVoiceHomeId, method, payload }),
    });
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    const refusedRequests: string[] = [];
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await lifecycle.toggle(target);
      await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
      const previousRun = localVoiceAgentRpc.readRetainedRun();
      const retained = readPersistedVoiceConversationRuntimeState({ managedSessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
      if (!previousRun || !retained) throw new Error('Expected admitted Voice Run and carrier');
      const primaryTerminal = ['terminal_run', 'inactive_terminal_carrier', 'terminal_with_duplicate', 'terminal_inventory_unreachable'].includes(targetState);
      if (primaryTerminal) previousRun.status = 'failed';
      // With an ended Run and others still running, the turn moves to one of those; End then stops that one.
      const primaryStopRefused = targetState !== 'sweep_terminal_member' && targetState !== 'terminal_with_duplicate';
      if (targetState === 'inactive_carrier' || targetState === 'inactive_terminal_carrier') {
        const carrier = storage.getState().sessions[retained.metadataSessionId];
        if (!carrier) throw new Error('Expected hydrated carrier');
        storage.__setState({ sessions: { ...storage.getState().sessions,
          [carrier.id]: { ...carrier, active: false },
        } });
      }
      const duplicateRuns = targetState === 'terminal_with_duplicate' || targetState === 'sweep_terminal_member' || targetState === 'unreachable_with_duplicate'
        ? [1, 2].map(index => ({ ...previousRun, runId: `duplicate-${index}`, status: 'running' as typeof previousRun.status }))
        : [];
      sessionRpcWithServerScope.mockImplementation(async request => {
        const payload = request.payload as { runId?: string };
        const duplicate = duplicateRuns.find(run => run.runId === payload.runId);
        if (duplicate && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return { run: duplicate };
        if (duplicate && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
          if (targetState === 'sweep_terminal_member' && duplicate.runId === 'duplicate-1') {
            duplicate.status = 'failed';
            return { ok: false, errorCode: 'target_unavailable', error: 'Target unavailable' };
          }
          duplicate.status = 'cancelled';
          return { ok: true };
        }
        if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST && duplicateRuns.length) {
          return { runs: [previousRun, ...duplicateRuns] };
        }
        if ((request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP && targetState !== 'sweep_terminal_member')
          || (targetState === 'terminal_inventory_unreachable' && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST)
          || ((targetState === 'unreachable' || targetState === 'inactive_carrier' || targetState === 'unreachable_with_duplicate') && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
          refusedRequests.push(request.method);
          const refusal = { ok: false, errorCode: 'target_unavailable', error: 'Target unavailable' };
          if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START) {
            // This also backs the signed Action fixture, which refused before creating a Run.
            return { ...refusal, details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
          }
          return refusal;
        }
        return responder(request);
      });
      if (targetState !== 'running') {
        // Real turn failure releases local media before the person presses End.
        const { sendLocalVoiceAgentTextTurn } = await import('./localVoiceEngine');
        await expect(sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Question', {
          localId: 'unavailable-target-turn', deliveryCommand: 'interrupt_and_send',
        })).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable' });
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
      } else {
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      }
      const failureBeforeEnd = lifecycle.getSnapshot();
      const callsBeforeEnd = sessionRpcWithServerScope.mock.calls.length;
      const end = await executeVoiceConversationAction('ui.voice_global.end', {
        expectedAttempt: getVoiceSessionPresentedAttemptId(),
      }, { navigate() {} });
      expect(end.status).toBe('completed');
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
      expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
      expect(refusedRequests.filter(method => method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(primaryStopRefused ? 1 : 0);
      const endRequests = sessionRpcWithServerScope.mock.calls.slice(callsBeforeEnd).map(([request]) => request);
      // Only a refused primary Stop needs its exact Run observation. A lost
      // Session read retries that same observation through the retained Action.
      const readRouteUnavailable = targetState === 'inactive_carrier' || targetState === 'unreachable'
        || targetState === 'unreachable_with_duplicate';
      const endReads = endRequests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
      expect(endReads).toHaveLength(!primaryStopRefused ? 0 : readRouteUnavailable ? 2 : 1);
      expect(endReads.every(request => (request.payload as { runId?: string }).runId === previousRun.runId)).toBe(true);
      if (duplicateRuns.length) expect(duplicateRuns.map(run => run.status)).toEqual(
        targetState === 'sweep_terminal_member' ? ['failed', 'cancelled'] : ['cancelled', 'cancelled'],
      );
      const metadata = readVoiceAgentRunMetadataFromSession({ sessionId: retained.metadataSessionId, serverId: localVoiceHomeId });
      const stopUnconfirmed = readRouteUnavailable || targetState === 'running';
      if (stopUnconfirmed) {
        expect(metadata?.runId).toBe(previousRun.runId);
        expect(lifecycle.getAttemptTargetSessionAddress()).toEqual(target);
        expect(lifecycle.getSnapshot()).toMatchObject({ errorCode: 'provider_error', errorRecoveryAction: 'retry' });
        expect(previousRun.status).toBe(primaryTerminal ? 'failed' : 'running');
      } else {
        expect(metadata).toBeNull();
        expect(lifecycle.getSnapshot().errorRecoveryAction).not.toBe('retry');
      }
      if (targetState === 'terminal_inventory_unreachable') {
        // Both the live Session route and its retained Action read report the
        // daemon's unavailability; the primary Stop remains authoritative.
        expect(warnings).toHaveBeenCalledWith(expect.stringContaining('[voiceRunRecovery]'),
          expect.objectContaining({ errorCode: 'target_unavailable' }));
        // Ending preserves the earlier genuine turn failure; optional cleanup
        // must not replace it with a new unconfirmed-Stop failure.
        expect(lifecycle.getSnapshot().errorCode).toBe(failureBeforeEnd.errorCode);
        expect(lifecycle.getSnapshot().errorMessage).toBe(failureBeforeEnd.errorMessage);
      }
      // Restore the same daemon for the unresolved-primary/duplicate case:
      // readmission must adopt its retained Run rather than require a new daemon.
      sessionRpcWithServerScope.mockImplementation(targetState === 'unreachable_with_duplicate'
        ? responder : request => freshDaemon.dispatch(request.method, request.payload));
      const start = stopUnconfirmed
        ? await executeVoiceConversationAction('ui.voice_global.recover', { expectedAttempt: getVoiceSessionPresentedAttemptId() }, { navigate() {} })
        : await executeVoiceConversationAction('ui.voice_global.start', {
          target: { kind: 'session', sessionAddress: target }, expectedAttempt: null,
        }, { navigate() {} });
      expect(start.status, start.status === 'unavailable' ? start.code : undefined).toBe('completed');
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      await expect(voiceAgentSessions.sendTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Fresh question', {
        userTranscript: { mode: 'suppress' },
      })).resolves.toMatchObject({ assistantText: 'Daemon reply' });
      if (targetState === 'unreachable_with_duplicate') expect(localVoiceAgentRpc.readRetainedRun()).toBe(previousRun);
      else expect(freshDaemon.readRetainedRun()?.runId).toBe('after-unavailable-end');
      expect(freshDaemon.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(0);
      expect(previousRun.status).toBe(primaryTerminal ? 'failed' : 'running');
      expect(refusedRequests.filter(method => method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(primaryStopRefused ? 1 : 0);
    } finally {
      warnings.mockRestore();
      sessionRpcWithServerScope.mockImplementation(targetState === 'unreachable_with_duplicate'
        ? responder : request => freshDaemon.dispatch(request.method, request.payload));
      await lifecycle.dispose();
      unsubscribe();
      setVoiceSessionLifecycleController(null);
    }
  });

  it.each([
    { prewarmOnConnect: true, freshStartup: 'ready', fixedGlobalAgent: false },
    { prewarmOnConnect: false, freshStartup: 'ready', fixedGlobalAgent: false },
    { prewarmOnConnect: false, freshStartup: 'failed', fixedGlobalAgent: false },
    { prewarmOnConnect: false, freshStartup: 'ready', fixedGlobalAgent: true },
  ] as const)('retires a terminal Run through public End and uses the actual fresh startup outcome (prewarm=$prewarmOnConnect, startup=$freshStartup, fixedGlobalAgent=$fixedGlobalAgent)', async ({ prewarmOnConnect, freshStartup, fixedGlobalAgent }) => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      welcome: { ...storage.getState().settings.voice.welcome, enabled: false },
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
          agent: { ...local.agent, prewarmOnConnect, ...(fixedGlobalAgent ? {
            agentSource: 'agent', agentId: 'codex', agentTargetKey: 'agent:happier.agent.codex/codex', agentIdentity: null,
          } : {}) },
          tts: { ...local.tts, autoSpeakReplies: false },
        } },
      },
    } } });
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
    const { sessionRpcWithServerScope, localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { getVoiceSessionPresentedAttemptId, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceConversationAction } = await import('@/sync/ops/actions/voiceConversationAction');
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = fixedGlobalAgent ? null : { serverId: localVoiceHomeId, sessionId: 's1' };
    const responder = sessionRpcWithServerScope.getMockImplementation()!;
    const { createRetainedVoiceAgentRpcBoundary } = await import('@/dev/testkit/harness/voiceAgentRpcBoundary');
    const freshDaemon = await createRetainedVoiceAgentRpcBoundary({ runId: 'fresh-recovered-run',
      async handleOtherRpc(method, payload) {
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START || method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
          const { ExecutionRunTurnStreamStartRequestSchema, ExecutionRunTurnStreamStartV2RequestSchema } = await import('@happier-dev/protocol/execution/runs/streaming');
          const input = (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2
            ? ExecutionRunTurnStreamStartV2RequestSchema : ExecutionRunTurnStreamStartRequestSchema).parse(payload);
          expect(input.runId).toBe('fresh-recovered-run');
          if (freshDaemon.readRetainedRun()?.status !== 'running') {
            return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
          }
        }
        return responder({ sessionId: 's1', serverId: localVoiceHomeId, method, payload });
      },
    });
    let recovered = false;
    // The external daemon rejects input and Stop against its terminal Run.
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (recovered) return freshDaemon.dispatch(request.method, request.payload);
      if (localVoiceAgentRpc.readRetainedRun()?.status === 'cancelled'
        && (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1)) {
        recovered = true;
        const response = await freshDaemon.dispatch(request.method, request.payload);
        if (freshStartup === 'failed') {
          const run = freshDaemon.readRetainedRun();
          if (!run) throw new Error('Expected acknowledged fresh Voice Run');
          // Row7 retains this failed startup outcome but not its Get payload.
          // Exercise the reachable case where initialization observes it.
          run.status = 'failed';
          run.error = { code: 'VOICE_AGENT_START_FAILED', message: 'preparation_pending: unavailable' };
        }
        return response;
      }
      if (localVoiceAgentRpc.readRetainedRun()?.status === 'cancelled'
        && (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2)) {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
      }
      return responder(request);
    });
    try {
      await expect(lifecycle.toggle(target), 'initial Start with a ready catalog').resolves.toBeUndefined();
      await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
      const stopped = localVoiceAgentRpc.readRetainedRun();
      if (!stopped) throw new Error('Expected admitted Voice Run');
      stopped.status = 'cancelled';
      const admissions = localVoiceAgentRpc.requests.filter(request => request.method.includes('ensure')).length;
      const { sendLocalVoiceAgentTextTurn } = await import('./localVoiceEngine');
      const { INPUT_STOPPED_BEFORE_READ } = await import('@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason');
      const { t } = await import('@/text');
      const ordinary = { localId: 'ordinary-terminal-input', deliveryCommand: 'interrupt_and_send' as const };
      await expect(sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Ordinary input', ordinary))
        .rejects.toMatchObject({ rpcErrorCode: INPUT_STOPPED_BEFORE_READ });
      expect(localVoiceAgentRpc.requests.filter(request => request.method.includes('ensure'))).toHaveLength(admissions);
      expect(stopped.status).toBe('cancelled');
      await expect(executeVoiceConversationAction('ui.voice_global.get', {}, { navigate() {} }))
        .resolves.toMatchObject({
          status: 'completed',
          voice: { status: 'disconnected', presentation: { failureMessage: t('session.runtimeFailure.inputStopped') } },
        });
      const expectedAttempt = getVoiceSessionPresentedAttemptId();
      expect(expectedAttempt).toEqual(expect.any(String));
      await expect(executeVoiceConversationAction('ui.voice_global.end', { expectedAttempt: 'stale-attempt' }, { navigate() {} }))
        .resolves.toMatchObject({ status: 'unavailable', code: 'stale_voice_attempt' });
      await expect(executeVoiceConversationAction('ui.voice_global.end', { expectedAttempt }, { navigate() {} }))
        .resolves.toMatchObject({ status: 'completed' });
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
      expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
      let acpReads = 0;
      if (fixedGlobalAgent) {
        const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
        const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
        setLocalVoiceHttpResponder(request => {
          if (request.path !== ACP_CATALOG_ROWS_ROUTE_V1) return undefined;
          acpReads += 1;
          return new Response(null, { status: 503 });
        });
        const scope = storage.getState().settingsScope!;
        await refreshAcpCatalog(scope);
        expect(getAcpCatalogSnapshot(scope)?.catalog.status).toBe('unavailable');
        acpReads = 0;
      }
      if (fixedGlobalAgent) {
        await expect(executeVoiceConversationAction('ui.voice_global.start', {
          target: { kind: 'global' }, expectedAttempt: null,
        }, { navigate() {} }), 'public Global Start after public End').resolves.toMatchObject({ status: 'completed' });
      } else {
        await expect(lifecycle.toggle(target), 'restart after public End with the unchanged configured Agent').resolves.toBeUndefined();
      }
      expect(lifecycle.getSnapshot().status).toBe('connected');
      const freshQuestion = voiceAgentSessions.sendTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Fresh question', {
        userTranscript: { mode: 'suppress' },
      });
      if (freshStartup === 'failed') {
        await expect(freshQuestion).rejects.toMatchObject({ rpcErrorCode: 'VOICE_AGENT_START_FAILED',
          message: 'preparation_pending: unavailable' });
        expect(freshDaemon.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
          || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2)).toHaveLength(0);
      } else {
        await expect(freshQuestion).resolves.toMatchObject({ assistantText: 'Daemon reply' });
        expect(freshDaemon.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2))
          .toHaveLength(1);
      }
      expect(stopped.status).toBe('cancelled');
      expect(freshDaemon.readRetainedRun()).toMatchObject({ runId: 'fresh-recovered-run',
        status: freshStartup === 'failed' ? 'failed' : 'running' });
      if (fixedGlobalAgent) {
        expect(freshDaemon.readRetainedRun()?.backendTarget).toMatchObject({ kind: 'builtInAgent', agentId: 'codex' });
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent).toMatchObject({
          agentSource: 'agent', agentId: 'codex', agentTargetKey: 'agent:happier.agent.codex/codex', agentIdentity: null,
        });
        // Run admission reads one complete Machine inventory. Unavailable
        // configured-ACP rows cannot block this selected bundled Agent.
        expect(acpReads).toBe(1);
      }
    } finally {
      await lifecycle.dispose();
      unsubscribe();
      setVoiceSessionLifecycleController(null);
    }
  });

  it.each(['end', 'close', 'provider', 'remount', 'account', 'dismiss'] as const)('cancels a pending Start waiting for an unanswered Stop on %s, then retries cleanup before Start', async (cancel) => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'agent',
          agent: { ...local.agent, prewarmOnConnect: true },
          tts: { ...local.tts, autoSpeakReplies: false },
        } },
      },
    } } });
    const { isLocalVoiceAgentActive } = await loadLocalVoiceEngineWithCompatState();
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { sessionRpcWithServerScope, localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    let lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    const responder = sessionRpcWithServerScope.getMockImplementation()!;
    let stalled = true;
    let entered!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const acknowledgement = new Promise<void>(resolve => { release = resolve; });
    let releaseInitializationRead!: () => void;
    const initializationRead = new Promise<void>(resolve => { releaseInitializationRead = resolve; });
    let heldInitializationRead = false;
    const initializationReadEntered = createDeferred<void>();
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (cancel === 'provider' && !heldInitializationRead
        && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET && localVoiceAgentRpc.readRetainedRun()) {
        heldInitializationRead = true;
        initializationReadEntered.resolve();
        // Keep the acknowledged Run in prewarm initialization. Its cleanup
        // must borrow retirement's live signal when preparation is cancelled.
        await initializationRead;
      }
      if (stalled && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
        entered();
        await acknowledgement;
      }
      return responder(request);
    });
    try {
      await lifecycle.toggle(target);
      await waitForLocalVoiceBoundaryEvent('agent-start');
      // This case retires an established Agent; daemon admission alone can
      // precede the client's post-start metadata/policy initialization.
      if (cancel === 'provider') {
        await initializationReadEntered.promise;
        expect(heldInitializationRead).toBe(true);
      } else {
        const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
        await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(isLocalVoiceAgentActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(true);
      }
      expect(localVoiceAgentRpc.readRetainedRun()?.status).toBe('running');
      let stopSettled = false;
      const stopping = lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID).catch(() => undefined).finally(() => { stopSettled = true; });
      await entering;
      if (cancel === 'remount') {
        const retiring = new AbortController();
        const retiringAttempt = lifecycle.dispose(retiring.signal);
        lifecycle = createVoiceSessionLifecycleController({ retiringAttempt, cancelRetiringAttempt: () => retiring.abort() });
        lifecycle.setConfiguredProviderId('local_conversation');
      }
      let settled = false;
      const starting = lifecycle.toggle(target).finally(() => { settled = true; });
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connecting', canStop: true });
      const cancelled = cancel === 'close' ? lifecycle.dispose()
        : cancel === 'provider' ? Promise.resolve(lifecycle.setConfiguredProviderId('off'))
        : lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
      await Promise.all([stopping, starting, cancelled]);
      expect(settled).toBe(true);
      expect(stopSettled).toBe(true);
      if (cancel === 'close') {
        // A disposed controller no longer republishes snapshots. Observe the
        // owned recording release rather than its frozen pre-disposal controls.
        expect(localVoiceSpeechOutputBoundary.fileRecording.stop).toHaveBeenCalled();
      } else {
        expect(lifecycle.getSnapshot()).toMatchObject({ mode: 'idle', canStop: false });
      }
      if (cancel === 'end' || cancel === 'account' || cancel === 'dismiss') expect(lifecycle.getSnapshot()).toMatchObject({
        status: 'error', errorCode: 'service_temporarily_unavailable', errorMessage: 'voice_previous_session_stop_failed',
        errorRecoveryAction: 'retry',
      });
      expect(localVoiceAgentRpc.readRetainedRun()?.status).toBe('running');
      stalled = false;
      if (cancel === 'account' || cancel === 'dismiss') {
        const failedSessionId = lifecycle.getSnapshot().sessionId ?? null;
        if (cancel === 'account') {
          lifecycle.rearmAfterCredentialAuthorityChange();
          expect(lifecycle.getSnapshot().status).toBe('error');
          lifecycle.rearmAfterCredentialAuthorityChange({ exactSessionAccountScopeChanged: true });
        } else {
          await lifecycle.dismissFailedAttempt('another-session');
          expect(lifecycle.getSnapshot().status).toBe('error');
          await lifecycle.dismissFailedAttempt(failedSessionId);
        }
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', mode: 'idle', canStop: false });
        expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
        await lifecycle.retry(failedSessionId ?? VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(lifecycle.getSnapshot().status).toBe('disconnected');
      }
      if (cancel === 'close') lifecycle = createVoiceSessionLifecycleController();
      lifecycle.setConfiguredProviderId('local_conversation');
      if (cancel === 'end') await lifecycle.retry(VOICE_AGENT_GLOBAL_SESSION_ID);
      else await lifecycle.toggle(target);
      await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot,
        snapshot => snapshot.status === 'connected' && snapshot.canStop === true);
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      await waitForLocalVoiceBoundaryEvent('agent-start', 2);
      const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
      await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
      expect(isLocalVoiceAgentActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(true);
    } finally {
      stalled = false;
      releaseInitializationRead();
      release();
      await lifecycle.dispose();
    }
  });

  it('starts the same conversation again when its computer went away before End and came back', async () => {
    const storage = await getStorage();
    const { settings, machines } = storage.getState();
    const local = readLocalConversationVoiceSettings(settings.voice);
    const machine = machines['machine-1'];
    const publishPresence = (active: boolean) => storage.__setState({ machines: { ...storage.getState().machines,
      'machine-1': { ...machine, active, presenceProtocolVersion: 1 } } });
    storage.__setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation',
      providers: { ...settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
        ...local, conversationMode: 'agent', agent: { ...local.agent, prewarmOnConnect: true },
        tts: { ...local.tts, autoSpeakReplies: false },
      } } },
    } } });
    await loadLocalVoiceEngineWithCompatState();
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId('local_conversation');
    const respond = sessionRpcWithServerScope.getMockImplementation()!;
    let away = false;
    sessionRpcWithServerScope.mockImplementation(async request => {
      if (away) throw Object.assign(new Error('target unavailable'), { rpcErrorCode: 'target_unavailable' });
      return respond(request);
    });
    try {
      await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 's1' });
      await waitForLocalVoiceBoundaryEvent('agent-start');
      const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
      await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
      away = true;
      publishPresence(false);
      await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID).catch(() => undefined);
      const failed = lifecycle.getSnapshot();
      expect(failed).toMatchObject({ canStop: false, errorMessage: 'machine_offline', errorRecoveryAction: 'retry' });
      away = false;
      publishPresence(true);
      await lifecycle.retry(failed.sessionId ?? '');
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      expect(lifecycle.getAttemptTargetSessionAddress()).toEqual({ serverId: localVoiceHomeId, sessionId: 's1' });
    } finally {
      away = false;
      await lifecycle.dispose();
    }
  });

  it('Retry starts again while the failed first Start still waits for its conversation', async () => {
    const storage = await getStorage();
    const { settings } = storage.getState();
    const local = readLocalConversationVoiceSettings(settings.voice);
    storage.__setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation',
      executionMachine: { mode: 'fixed', machineId: 'machine-1' },
      providers: { ...settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
        ...local, conversationMode: 'agent',
        stt: { ...local.stt, provider: 'local_neural', localNeural: {
          assetId: LOCAL_VOICE_STT_PACK_ID, language: 'en', execution: 'daemon',
        } },
      } } },
    } } });
    await loadLocalVoiceEngineWithCompatState();
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId('local_conversation');
    let reconnected = false;
    const firstSpawnRequested = createDeferred<void>();
    const firstSpawnAnswer = createDeferred<void>();
    const machineRpc = machineRpcWithServerScope.getMockImplementation()!;
    let firstSpawnResponse: Promise<unknown> | undefined;
    machineRpcWithServerScope.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_SPAWN_NEW && !reconnected) {
        firstSpawnResponse = firstSpawnAnswer.promise.then(() => machineRpc(request));
        firstSpawnRequested.resolve();
        return firstSpawnResponse;
      }
      if (request.method !== RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM) return machineRpc(request);
      if (!reconnected) {
        // Fail recognition warm-up while the daemon is still answering the first carrier spawn.
        await firstSpawnRequested.promise;
        throw new Error('socket has been disconnected');
      }
      return { ok: true, models: [] };
    });
    // Start muted so this test exercises call recovery without a live microphone stream.
    const first = lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 's1' }, undefined, true).catch(() => undefined);
    try {
      const failed = await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot,
        snapshot => snapshot.errorRecoveryAction === 'retry');
      reconnected = true;
      await lifecycle.retry(failed.sessionId ?? '');
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
      expect(firstSpawnResponse).toBeDefined();
      firstSpawnAnswer.resolve();
      await firstSpawnResponse;
      await first;
      // The late answer to the first Start changes nothing about the running call.
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
      expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
    } finally {
      firstSpawnAnswer.resolve();
      firstSpawnRequested.resolve();
      await lifecycle.dispose();
    }
  });

  it('stops Say before acquiring a fresh conversation microphone', async () => {
    const localVoiceEngine = await loadLocalVoiceEngineWithCompatState();
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'direct_session',
          tts: { ...local.tts, provider: 'device', autoSpeakReplies: false },
        } },
      },
    } } });
    const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
    const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
    const sayPlayback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
    const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep reading until I start the microphone.' });
    try {
      await sayPlayback.started;
      let phaseAtCapture: string | null = null;
      const record = localVoiceSpeechOutputBoundary.fileRecording.start.getMockImplementation();
      localVoiceSpeechOutputBoundary.fileRecording.start.mockImplementationOnce(async (...args) => {
        phaseAtCapture = localVoiceTtsController.readSay();
        if (!record) throw new Error('Recording OS boundary unavailable');
        return await record(...args);
      });
      await localVoiceEngine.toggleLocalVoiceTurn('s1');
      expect(phaseAtCapture).toBe('idle');
      expect(await saying).toEqual({ status: 'cancelled' });
      expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    } finally {
      sayPlayback(); localVoiceTtsController.stopSay(); await saying;
      await localVoiceEngine.stopLocalVoiceSession();
    }
  });

  it.each([
    'recorded', 'device', 'device-committed', 'recorded-starting', 'recorded-starting-finite', 'recorded-starting-replace',
    'recorded-stop-failed', 'recorded-starting-stop-failed', 'recorded-muted', 'recorded-reset', 'recorded-reset-then-end',
  ] as const)('discards %s conversation input before Say and leaves the microphone idle', async capture => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local, conversationMode: 'direct_session',
          stt: capture.startsWith('device') ? { ...local.stt, provider: 'device' } : local.stt,
          handsFree: { ...local.handsFree, enabled: capture === 'device' },
          tts: { ...local.tts, provider: 'device', autoSpeakReplies: false },
        } },
      },
    } } });
    speechRecStart.mockImplementation(() => { emitSpeechRecEvent('start'); emitSpeechRecEvent('audiostart'); });
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
    const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
    const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const { acknowledgeVoiceSessionRuntimeReady, setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
    const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
    const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
    const { localVoiceHomeId } = await import('./localVoiceEngine.testHarness');
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    const lifecycle = createVoiceSessionLifecycleController();
    setVoiceSessionLifecycleController(lifecycle);
    acknowledgeVoiceSessionRuntimeReady(true);
    const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot()));
    lifecycle.setConfiguredProviderId('local_conversation');
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    const recorderStarting = createDeferred<void>();
    const admitRecorder = createDeferred<{ recordingId: string }>();
    if (capture === 'recorded-starting' || capture === 'recorded-starting-finite' || capture === 'recorded-starting-replace' || capture === 'recorded-starting-stop-failed') {
      localVoiceSpeechOutputBoundary.fileRecording.start.mockImplementationOnce(async () => {
        recorderStarting.resolve(); return await admitRecorder.promise;
      });
    }
    const starting = lifecycle.toggle(target);
    try {
      if (capture === 'recorded-starting-stop-failed') {
        await recorderStarting.promise;
        const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Do not speak after a failed late native stop.' });
        localVoiceSpeechOutputBoundary.fileRecording.stop.mockRejectedValueOnce(new Error('file_recording_stop_failed'));
        admitRecorder.resolve({ recordingId: 'local-engine-recording' });
        await starting;
        expect(await saying).toMatchObject({ status: 'unavailable' });
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
        expect(localVoiceTtsController.readSay()).toBe('idle');
        expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        return;
      }
      if (capture === 'recorded-starting-replace') {
        await recorderStarting.promise;
        // Only the clock is synthetic. Native start remains genuinely pending;
        // Say must not borrow End's existing 1s terminal-abandonment shortcut.
        vi.useFakeTimers();
        const first = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Superseded answer.' });
        let replacement = first;
        try {
          await vi.advanceTimersByTimeAsync(1_001);
          expect(localVoiceTtsController.readSay()).toBe('preparing');
          expect(expoSpeechSpeak).not.toHaveBeenCalled();
          replacement = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Current answer.' });
          await vi.advanceTimersByTimeAsync(1_001);
          expect(localVoiceTtsController.readSay()).toBe('preparing');
          expect(expoSpeechSpeak).not.toHaveBeenCalled();
        } finally {
          admitRecorder.resolve({ recordingId: 'local-engine-recording' });
          await starting;
          await Promise.all([first, replacement]);
          vi.useRealTimers();
        }
        expect(await first).toEqual({ status: 'cancelled' });
        expect(await replacement).toEqual({ status: 'completed' });
        expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Current answer.']);
        expect(localVoiceSpeechOutputBoundary.fileRecording.stop).toHaveBeenCalled();
        return;
      }
      if (capture === 'recorded-starting-finite') {
        await recorderStarting.promise;
        const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Finish the admitted answer.' });
        // Say demand-loads its controller (b85e2f7b4a6), so preparing is published after that import.
        await waitForTestEvent(localVoiceTtsController.subscribeSay, localVoiceTtsController.readSay, state => state !== 'idle');
        expect(localVoiceTtsController.readSay()).toBe('preparing');
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
          ...storage.getState().settings.voice, providerId: null,
        } } });
        admitRecorder.resolve({ recordingId: 'local-engine-recording' });
        await starting;
        expect(await saying).toEqual({ status: 'completed' });
        expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Finish the admitted answer.']);
        expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'The next readout needs Voice.' })).toMatchObject({ status: 'unavailable', code: 'provider_unselected' });
        return;
      }
      if (capture === 'recorded-starting') {
        await recorderStarting.promise;
        const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Read this answer.' });
        // Say demand-loads its controller (b85e2f7b4a6), so preparing is published after that import.
        await waitForTestEvent(localVoiceTtsController.subscribeSay, localVoiceTtsController.readSay, state => state !== 'idle');
        expect(localVoiceTtsController.readSay()).toBe('preparing');
        await waitForTestEvent(lifecycle.subscribe, lifecycle.getSnapshot,
          snapshot => snapshot.status === 'connected' && snapshot.mode === 'idle');
        localVoiceTtsController.stopSay();
        admitRecorder.resolve({ recordingId: 'local-engine-recording' });
        await starting;
        expect(await saying).toEqual({ status: 'cancelled' });
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'idle' });
        expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        expect(localVoiceSpeechOutputBoundary.fileRecording.stop).toHaveBeenCalled();
        return;
      }
      await starting;
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening' });
      if (capture === 'recorded-reset' || capture === 'recorded-reset-then-end') {
        // The iOS media server already discarded the recorder, so native can acknowledge the stop without a file.
        const recorder = localVoiceSpeechOutputBoundary.fileRecording;
        recorder.stop.mockResolvedValueOnce({});
        if (capture === 'recorded-reset-then-end') await lifecycle.stop(target.sessionId);
        expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Read after the audio reset.' }))
          .toEqual({ status: 'completed' });
        expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Read after the audio reset.']);
        expect(recorder.stop.mock.calls).toEqual([[{ recordingId: 'local-engine-recording' }]]);
        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        return;
      }
      if (capture === 'device-committed') {
        const enqueueEntered = createDeferred<void>();
        const acknowledgeEnqueue = createDeferred<void>();
        const enqueue = localVoicePendingEnqueue.getMockImplementation();
        if (!enqueue) throw new Error('Missing pending-message HTTP boundary');
        localVoicePendingEnqueue.mockImplementationOnce(async (...args) => {
          enqueueEntered.resolve();
          await acknowledgeEnqueue.promise;
          return await enqueue(...args);
        });
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Preserve this committed input', confidence: 0.9 }] });
        const committed = lifecycle.commitInput(target.sessionId);
        try {
          await enqueueEntered.promise;
          expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Read while the committed input settles.' })).toEqual({ status: 'completed' });
          acknowledgeEnqueue.resolve();
          await committed;
          expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'idle' });
          expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
          // Only a new explicit mic action may admit fresh hands-free input.
          const { toggleLocalVoiceTurn } = await import('./localVoiceEngine');
          await toggleLocalVoiceTurn(target.sessionId);
          expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'listening' });
        } finally {
          acknowledgeEnqueue.resolve();
          await committed;
        }
        return;
      }
      if (capture === 'recorded-muted') {
        const { setLocalVoiceMuted } = await import('./localVoiceEngine');
        await setLocalVoiceMuted(target.sessionId, true);
      }
      if (capture === 'recorded-stop-failed') {
        // Only a successful native SDK acknowledgement closes this physical
        // recorder. A failed first Say must retain enough ownership to retry.
        const stop = localVoiceSpeechOutputBoundary.fileRecording.stop.getMockImplementation();
        if (!stop) throw new Error('Missing native recording stop boundary');
        let stopRefused = true;
        let recordingOpen = true;
        localVoiceSpeechOutputBoundary.fileRecording.stop.mockImplementation(async (...args) => {
          if (stopRefused) throw new Error('file_recording_stop_failed');
          const result = await stop(...args);
          recordingOpen = false;
          return result;
        });
        expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Do not speak over a failed microphone stop.' })).toMatchObject({ status: 'unavailable' });
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
        expect(localVoiceTtsController.readSay()).toBe('idle');
        expect(recordingOpen).toBe(true);
        stopRefused = false;
        let recordingOpenAtSpeech: boolean | null = null;
        expoSpeechSpeak.mockImplementation((_text, options) => {
          recordingOpenAtSpeech = recordingOpen;
          options?.onStart?.(); options?.onDone?.();
        });
        expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Retry after the recorder really stops.' })).toMatchObject({ status: 'completed' });
        expect(recordingOpenAtSpeech).toBe(false);
        expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        return;
      }
      if (capture === 'device') emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: 'Discard this input', confidence: 0.9 }] });
      let captureModeAtSpeech: string | null = null;
      expoSpeechSpeak.mockImplementation((_text, options) => {
        captureModeAtSpeech = lifecycle.getSnapshot().mode;
        options?.onStart?.(); options?.onDone?.();
      });
      expect(await executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Read this answer.' })).toEqual({ status: 'completed' });
      expect(captureModeAtSpeech).toBe('idle');
      localVoiceTtsController.stopSay();
      if (capture === 'recorded-muted') {
        const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
        const { toggleLocalVoiceTurn, setLocalVoiceMuted } = await import('./localVoiceEngine');
        expect(getVoiceConversationRuntimeSnapshot().micMuted).toBe(true);
        await toggleLocalVoiceTurn(target.sessionId);
        expect(localVoiceSpeechOutputBoundary.fileRecording.setMuted).toHaveBeenLastCalledWith({
          recordingId: 'local-engine-recording', muted: true,
        });
        // Existing unmute control changes the preference; Say never does.
        await setLocalVoiceMuted(target.sessionId, false);
        expect(getVoiceConversationRuntimeSnapshot().micMuted).toBe(false);
        return;
      }
      emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Discard this input', confidence: 0.9 }] });
      emitSpeechRecEvent('end');
      expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', mode: 'idle' });
      expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
      expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
    } finally {
      admitRecorder.resolve({ recordingId: 'local-engine-recording' });
      await starting;
      localVoiceTtsController.stopSay();
      await lifecycle.stop(target.sessionId);
      unsubscribe();
    }
  }, 180_000);

  it('stops an in-progress recording turn without sending', async () => {
    const { toggleLocalVoiceTurn, getLocalVoiceState, stopLocalVoiceSession } = await loadLocalVoiceEngineWithCompatState();

    await toggleLocalVoiceTurn('s1');
    expect(getLocalVoiceState().status).toBe('recording');

    await stopLocalVoiceSession();
    expect(getLocalVoiceState()).toMatchObject({
      status: 'idle',
      error: null,
    });
    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    expect(localVoiceSpeechTranscription.mock.calls.length).toBe(0);
  });

  it('does not send a recorded-audio transcript that resolves after End Voice', async () => {
    const storage = await getStorage();
    let resolveTranscription!: (text: string) => void;
    localVoiceSpeechTranscription.mockImplementationOnce(() => new Promise((resolve) => {
      resolveTranscription = resolve;
    }));

    const { toggleLocalVoiceTurn, stopLocalVoiceSession } = await loadLocalVoiceEngineWithCompatState();

    await toggleLocalVoiceTurn('s1');
    const stopAndTranscribe = toggleLocalVoiceTurn('s1');
    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    await waitForLocalVoiceBoundaryEvent('transcription');
    expect(localVoiceSpeechTranscription, JSON.stringify({
      snapshot: getVoiceConversationRuntimeSnapshot(),
      providerId: storage.getState().settings.voice.providerId,
    })).toHaveBeenCalledOnce();

    await stopLocalVoiceSession();
    resolveTranscription('late transcript');
    await stopAndTranscribe;

    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
  });

  it.each(['top_bar', 'island'] as const)('retains global Read aloud Stop in %s after Voice is disabled', async container => {
    const storage = await getStorage();
    const config = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice, providerId: 'local_conversation',
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...config, tts: { ...config.tts, provider: 'device' } } },
      },
    } }, localSettings: { ...storage.getState().localSettings, voicePresenceContainer: container } });
    const React = await import('react');
    const { act } = await import('react-test-renderer');
    const { Dimensions } = await import('react-native');
    // Device/window dimensions are the external input; container selection stays real.
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
    const { VoiceTopBarPresenceMount } = await import('@/components/voice/presence/VoiceTopBarPresence');
    const { VoicePresenceAppShellMount } = await import('@/components/voice/presence/VoicePresenceAppShellMount');
    const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
    const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
    const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
    const saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep Stop reachable.' });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      await playback.started;
      screen = await renderScreen(React.createElement(SessionCockpitChromeRegistryProvider, null,
        React.createElement(VoiceTopBarPresenceMount), React.createElement(VoicePresenceAppShellMount)));
      if (container === 'island') {
        await act(async () => {
          screen!.findByTestId('voice-presence-float-host')!.props.onLayout({
            nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } },
          });
        });
      }
      const stopId = container === 'top_bar' ? 'voice-top-bar-read-aloud-stop' : 'voice-island-read-aloud-stop';
      expect(screen.findByTestId(stopId)).not.toBeNull();
      await act(() => storage.__setState({ settings: { ...storage.getState().settings,
        featureToggles: { ...storage.getState().settings.featureToggles, voice: false },
        voice: { ...storage.getState().settings.voice, providerId: 'off' },
      } }));
      expect(localVoiceTtsController.readSay()).toBe('speaking');
      expect(screen.findByTestId(stopId)).not.toBeNull();
      screen.pressByTestId(stopId);
      expect(await saying).toEqual({ status: 'cancelled' });
    } finally {
      playback(); localVoiceTtsController.stopSay(); await saying;
      await screen?.unmount(); dimensions.mockRestore();
    }
  });

  it('preserves an already committed recorded transcript while Say takes output', async () => {
    const storage = await getStorage();
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({ settings: { ...storage.getState().settings, voice: {
      ...storage.getState().settings.voice,
      providers: { ...storage.getState().settings.voice.providers,
        local_conversation: { schemaVersion: 1, config: { ...local,
          tts: { ...local.tts, provider: 'device', autoSpeakReplies: true },
        } },
      },
    } } });
    const transcription = createDeferred<string>();
    localVoiceSpeechTranscription.mockImplementationOnce(() => transcription.promise);
    const accepted = createDeferred<void>();
    localVoicePendingEnqueue.mockImplementationOnce(async request => {
      await publishLocalVoiceSubmittedUserMessage(request);
      const result = acknowledgeLocalVoicePendingEnqueue(request);
      accepted.resolve();
      return result;
    });
    const { toggleLocalVoiceTurn, stopLocalVoiceSession, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
    const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
    const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
    const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
    let saying: ReturnType<typeof executeVoiceSpeechAction> | undefined;
    await toggleLocalVoiceTurn('s1');
    const committed = toggleLocalVoiceTurn('s1');
    try {
      await waitForLocalVoiceBoundaryEvent('transcription');
      saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Read another answer.' });
      await playback.started;
      const submitted = Promise.race([accepted.promise.then(() => true), committed.then(() => false)]);
      transcription.resolve('Keep this already committed utterance.');
      expect(await submitted).toBe(true);
      await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'committed-stt-after-say', text: 'The committed reply stays in the transcript.' });
      await committed;
      expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Read another answer.']);
      expect(localVoiceTtsController.readSay()).toBe('speaking');
      expect(getLocalVoiceState().status).toBe('idle');
      playback();
      expect(await saying).toEqual({ status: 'completed' });
    } finally {
      playback(); localVoiceTtsController.stopSay(); await saying;
      transcription.resolve('Keep this already committed utterance.');
      await stopLocalVoiceSession();
      await committed;
    }
  });

  it('retires recorded capture when native Unmute fails without publishing unmuted input', async () => {
    const { toggleLocalVoiceTurn, setLocalVoiceMuted, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    await toggleLocalVoiceTurn('recorded-unmute');
    expect(getLocalVoiceState().status).toBe('recording');
    await setLocalVoiceMuted('recorded-unmute', true);
    expect(getVoiceConversationRuntimeSnapshot().micMuted).toBe(true);
    localVoiceSpeechOutputBoundary.fileRecording.setMuted.mockRejectedValueOnce(new Error('file_recording_resume_failed'));
    await expect(setLocalVoiceMuted('recorded-unmute', false)).rejects.toThrow('file_recording_resume_failed');
    expect(getLocalVoiceState().status).toBe('idle');
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({ state: 'disconnected', micMuted: true });
    expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
  });

  it.each(['acknowledges', 'rejects'] as const)('ignores a retired native Unmute that %s after the same target starts again', async outcome => {
    const { toggleLocalVoiceTurn, setLocalVoiceMuted, stopLocalVoiceSession, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    await toggleLocalVoiceTurn('recorded-retry');
    await setLocalVoiceMuted('recorded-retry', true);
    let resolveResume!: () => void;
    let rejectResume!: (error: Error) => void;
    const resume = new Promise<void>((resolve, reject) => { resolveResume = resolve; rejectResume = reject; });
    const resumeEntered = createDeferred<void>();
    localVoiceSpeechOutputBoundary.fileRecording.setMuted.mockImplementationOnce(async () => { resumeEntered.resolve(); await resume; });
    const unmuting = setLocalVoiceMuted('recorded-retry', false).catch(error => error);
    await resumeEntered.promise;
    expect(localVoiceSpeechOutputBoundary.fileRecording.setMuted).toHaveBeenLastCalledWith({
      recordingId: 'local-engine-recording', muted: false,
    });
    try {
      await stopLocalVoiceSession();
      await toggleLocalVoiceTurn('recorded-retry');
      await setLocalVoiceMuted('recorded-retry', true);
      expect(getLocalVoiceState().status).toBe('recording');
      expect(localVoiceSpeechOutputBoundary.fileRecording.setMuted).toHaveBeenLastCalledWith({
        recordingId: 'local-engine-recording', muted: true,
      });
    } finally {
      if (outcome === 'rejects') rejectResume(new Error('file_recording_resume_failed'));
      else resolveResume();
    }
    await unmuting;
    expect(getLocalVoiceState().status).toBe('recording');
    expect(getVoiceConversationRuntimeSnapshot().micMuted).toBe(true);
  });

  it('still releases Local Agent execution and effect custody when finalized-recording cleanup fails during End Voice', async () => {
    const cleanupFailure = new Error('recording_delete_failed');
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
              agent: {
                ...readLocalConversationVoiceSettings(storage.getState().settings.voice).agent,
                prewarmOnConnect: true,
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
        s1: {
          id: 's1',
          active: true,
          presence: 'online',
          modelMode: 'default',
          metadata: { flavor: 'claude' },
        },
      },
    });
    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { voiceCaptureAdmissionController } = await import(
      '@/voice/runtime/input/VoiceCaptureAdmissionController'
    );
    const { voiceRuntimeLevelStore } = await import('@/voice/runtime/levels/voiceRuntimeLevelStore');
    const { getRetainedLocalVoiceEffectOutcomes } = await import(
      '@/voice/tools/localVoiceEffectOutcomeCustody'
    );
    const {
      getLocalVoiceState,
      isLocalVoiceAgentActive,
      stopLocalVoiceSession,
      toggleLocalVoiceTurn,
    } = await loadLocalVoiceEngineWithCompatState();

    await toggleLocalVoiceTurn('s1');
    await waitForLocalVoiceBoundaryEvent('agent-start');
    const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
    await voiceAgentSessions.ensureRunning(VOICE_AGENT_GLOBAL_SESSION_ID);
    expect(localVoiceAgentRpc.readRetainedRun(), JSON.stringify(getVoiceConversationRuntimeSnapshot())).toMatchObject({ status: 'running', intent: 'voice_agent' });
    expect(isLocalVoiceAgentActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(true);
    expect(voiceRuntimeLevelStore.getSnapshot().inputSourceActive).toBe(true);
    getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID).set('effect-1', {
      fingerprint: 'effect-fingerprint',
      outcome: Promise.resolve({ result: { t: 'sendSessionMessage', args: {}, result: { ok: true } }, permitsNextEffect: true }),
    });

    fileDelete.mockImplementationOnce(() => { throw cleanupFailure; });
    await expect(stopLocalVoiceSession()).rejects.toBe(cleanupFailure);

    expect(fileDelete).toHaveBeenCalledOnce();
    expect(localVoiceAgentRpc.readRetainedRun()).toBeNull();
    expect(isLocalVoiceAgentActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
    expect(getRetainedLocalVoiceEffectOutcomes(VOICE_AGENT_GLOBAL_SESSION_ID).size).toBe(0);
    expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({
      inputLevel: 0,
      inputSourceActive: false,
    });
    const dictation = voiceCaptureAdmissionController.acquire('dictation');
    expect(dictation.status).toBe('acquired');
    if (dictation.status === 'acquired') {
      dictation.lease.release();
    }
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      state: 'disconnected',
      micMuted: false,
      error: {
        reason: 'recording_cleanup_failed',
      },
    });
    expect(getLocalVoiceState()).toMatchObject({
      status: 'idle',
      error: 'recording_cleanup_failed',
    });
    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
  });

  it('stops device STT recording without sending', async () => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          providers: {
            ...storage.getState().settings.voice.providers,
            local_direct: { schemaVersion: 1, config: {
              ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
              stt: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).stt,
                provider: 'device',
              },
              tts: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).tts,
                autoSpeakReplies: false,
              },
            } },
          },
        },
      },
    });

    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { toggleLocalVoiceTurn, stopLocalVoiceSession } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');
    expect(speechRecStart).toHaveBeenCalledTimes(1);

    const stopPromise = stopLocalVoiceSession();
    expect(speechRecStop).toHaveBeenCalledTimes(1);
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'ending',
      error: null,
    });
    emitSpeechRecEvent('end', {});
    await stopPromise;

    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
      error: null,
    });
  });

  it.each(['cancel', 'input rejection'] as const)('settles an in-flight Direct turn on %s and stays connected', async outcome => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          providers: {
            ...storage.getState().settings.voice.providers,
            local_direct: { schemaVersion: 1, config: {
              ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
              tts: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).tts,
                autoSpeakReplies: true,
                provider: 'device',
              },
            } },
          },
        },
      },
    });

    localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

    const { getVoiceConversationRuntimeSnapshot, useVoiceConversationRuntimeStore } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { abortLocalVoiceTurn, toggleLocalVoiceTurn } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');
    const stopPromise = toggleLocalVoiceTurn('s1');

    await waitForTestEvent(useVoiceConversationRuntimeStore.subscribe, getVoiceConversationRuntimeSnapshot,
      snapshot => snapshot.controlSessionId === 's1' && snapshot.state === 'thinking' && snapshot.error === null);
    expect(getVoiceConversationRuntimeSnapshot(), JSON.stringify({ providerId: storage.getState().settings.voice.providerId })).toMatchObject({
        controlSessionId: 's1',
        state: 'thinking',
        error: null,
    });
    // This admitted turn proves that the same real outbound boundary observed
    // by the End negatives actually receives direct-session submissions.
    await waitForLocalVoiceBoundaryEvent('pending-enqueue');
    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();

    const observedStates: string[] = [];
    const unsubscribe = useVoiceConversationRuntimeStore.subscribe(({ snapshot }) => observedStates.push(snapshot.state));
    try {
      if (outcome === 'input rejection') {
        const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
        const { readRuntimeIssueMessageMeta } = await import('@/components/sessions/transcript/events/runtimeIssueMessage');
        const inputId = localVoicePendingEnqueue.mock.lastCall?.[0].body.localId;
        if (typeof inputId !== 'string') throw new Error('Expected an acknowledged Voice input id');
        const issue = SessionRuntimeIssueV1Schema.parse({
          v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
          code: 'plugin_mcp_preparation_unavailable', occurredAt: 1, inputRejected: true,
        });
        const publishRejection = (id: string) => publishLocalVoiceAssistantMessage({
          sessionId: 's1', id, localId: runtimeFailureDiagnosticLocalId(id),
          text: 'The Agent rejected the input.', meta: { source: 'runtime', runtimeIssueV1: issue },
        });
        await publishRejection('another-input');
        await vi.waitFor(() => expect(readStoredSessionMessages(storage.getState(), 's1')
          .some(row => row.localId === runtimeFailureDiagnosticLocalId('another-input'))).toBe(true));
        expect(getVoiceConversationRuntimeSnapshot().state).toBe('thinking');
        await publishRejection(inputId);
        await vi.waitFor(() => expect(getVoiceConversationRuntimeSnapshot().state).toBe('connected'));
        const row = readStoredSessionMessages(storage.getState(), 's1').find(message => message.localId === runtimeFailureDiagnosticLocalId(inputId));
        expect(readRuntimeIssueMessageMeta(row?.meta)).toEqual(issue);
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
      } else {
        await abortLocalVoiceTurn('s1');
      }
      await stopPromise;

      expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
        controlSessionId: 's1',
        state: 'connected',
        error: null,
      });
      expect(observedStates).not.toContain('ending');
      expect(observedStates).not.toContain('disconnected');
    } finally {
      unsubscribe();
      await abortLocalVoiceTurn('s1');
      await stopPromise;
    }
  });


  it('does not revive connected state when an in-flight endpoint-driven STT stop settles after stopLocalVoiceSession', async () => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          providers: {
            ...storage.getState().settings.voice.providers,
            local_direct: { schemaVersion: 1, config: {
              ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
              stt: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).stt,
                provider: 'local_neural',
                localNeural: { assetId: LOCAL_VOICE_STT_PACK_ID, language: 'en' },
              },
              tts: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).tts,
                autoSpeakReplies: false,
              },
              handsFree: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).handsFree,
                enabled: false,
              },
            } },
          },
        },
      },
    });

    const sherpaFinishEntered = createDeferred<void>();
    const sherpaFinishDeferred = createDeferred<{ status: 'finalized'; text: string }>();
    sherpaStreamingFinish.mockImplementationOnce(() => {
      sherpaFinishEntered.resolve();
      return sherpaFinishDeferred.promise;
    });

    const { getVoiceConversationRuntimeSnapshot, useVoiceConversationRuntimeStore } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { toggleLocalVoiceTurn, stopLocalVoiceSession } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');

    // Begin stopSttAndSend (leaves stopEndpointDrivenCapture pending on sherpaStreamingFinish).
    const finishTurnPromise = toggleLocalVoiceTurn('s1');
    await sherpaFinishEntered.promise;
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'transcribing',
    });

    // Explicit End finishes while stopEndpointDrivenCapture is still settling.
    await stopLocalVoiceSession();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
      error: null,
    });

    // Late endpoint-driven stop completion (ignore) must not revive connected state.
    sherpaFinishDeferred.resolve({ status: 'finalized', text: '' });
    await finishTurnPromise;

    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
      error: null,
    });
  });

  it('does not dispatch a late endpoint-driven transcript or revive connected state when a transcript lands during stopLocalVoiceSession', async () => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          providers: {
            ...storage.getState().settings.voice.providers,
            local_direct: { schemaVersion: 1, config: {
              ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
              stt: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).stt,
                provider: 'local_neural',
                localNeural: { assetId: LOCAL_VOICE_STT_PACK_ID, language: 'en' },
              },
              tts: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).tts,
                autoSpeakReplies: false,
              },
              handsFree: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).handsFree,
                enabled: false,
              },
            } },
          },
        },
      },
    });

    const sherpaFinishEntered = createDeferred<void>();
    const sherpaFinishDeferred = createDeferred<{ status: 'finalized'; text: string }>();
    sherpaStreamingFinish.mockImplementationOnce(() => {
      sherpaFinishEntered.resolve();
      return sherpaFinishDeferred.promise;
    });

    const { getVoiceConversationRuntimeSnapshot, useVoiceConversationRuntimeStore } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { toggleLocalVoiceTurn, stopLocalVoiceSession } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');

    const finishTurnPromise = toggleLocalVoiceTurn('s1');
    await sherpaFinishEntered.promise;
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'transcribing',
    });

    // Explicit End finishes before the in-flight endpoint-driven STT stop settles.
    await stopLocalVoiceSession();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
      error: null,
    });

    sherpaFinishDeferred.resolve({ status: 'finalized', text: 'late phrase after stop' });
    await finishTurnPromise;

    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
      error: null,
    });
  });

  it('does not revive connected state from prepareLocalVoiceForReadAloud or abortLocalVoiceTurn after stopLocalVoiceSession', async () => {
    const storage = await getStorage();
    storage.__setState({
      settings: {
        ...storage.getState().settings,
        voice: {
          ...storage.getState().settings.voice,
          providerId: 'local_direct',
          providers: {
            ...storage.getState().settings.voice.providers,
            local_direct: { schemaVersion: 1, config: {
              ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
              stt: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).stt,
                provider: 'device',
              },
              tts: {
                ...readLocalDirectVoiceSettings(storage.getState().settings.voice).tts,
                autoSpeakReplies: false,
              },
            } },
          },
        },
      },
    });

    const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
    const { abortLocalVoiceTurn, prepareLocalVoiceForReadAloud, stopLocalVoiceSession, toggleLocalVoiceTurn } = await import('./localVoiceEngine');

    await toggleLocalVoiceTurn('s1');
    const stopPromise = stopLocalVoiceSession();
    emitSpeechRecEvent('end', {});
    await stopPromise;

    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
    });

    await prepareLocalVoiceForReadAloud();
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
    });

    await abortLocalVoiceTurn('s1');
    expect(getVoiceConversationRuntimeSnapshot()).toMatchObject({
      controlSessionId: 's1',
      state: 'disconnected',
    });
  });

});
