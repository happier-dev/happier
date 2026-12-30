import { readLocalConversationVoiceSettings, readLocalDirectVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';
import type { VoiceSessionSnapshot } from '@/voice/session/types';
import { voiceConversationRuntimeMachine } from '@/voice/runtime/machine/VoiceConversationRuntimeMachine';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import {
    expoSpeechSpeak,
    expoSpeechStop,
    emitSpeechRecEvent,
    getStorage,
    loadLocalVoiceEngineWithCompatState,
    registerLocalVoiceEngineHarnessHooks,
    localVoicePendingEnqueue,
    localVoiceHomeId,
    machineRpcWithServerScope,
    sessionRpcWithServerScope,
    readLocalVoiceHttpRequests,
    localVoiceSpeechOutputBoundary,
    localVoiceSpeechTranscription,
    acknowledgeLocalVoicePendingEnqueue,
    speechRecStart,
    speechRecStop,
    publishLocalVoiceAssistantMessage,
    publishLocalVoiceSubmittedUserMessage,
    setNextRecorderPrepareError,
    setLocalVoiceHttpResponder,
    waitForLocalVoiceBoundaryEvent,
    waitForLocalVoiceState,
} from './localVoiceEngine.testHarness';

let localVoiceEngine: Awaited<ReturnType<typeof loadLocalVoiceEngineWithCompatState>>;

async function waitForVoiceStatus(getStatus: () => string, expectedStatus: string) {
    await waitForLocalVoiceState(state => state.status === expectedStatus);
    expect(getStatus()).toBe(expectedStatus);
}

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('local voice engine TTS behavior', () => {
    registerLocalVoiceEngineHarnessHooks();

    beforeEach(async () => {
        localVoiceEngine = await loadLocalVoiceEngineWithCompatState();
        speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
    }, 180_000);

    async function configureLocalSpeech(ttsProvider: 'device' | 'local_neural' = 'local_neural',
        conversationMode: 'direct_session' | 'agent' = 'direct_session') {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode, stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: ttsProvider, autoSpeakReplies: true,
                    localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                        voiceId: 'af_heart', speed: 1, execution: 'daemon' } },
            } } },
        } } });
        const onlineMachine = storage.getState().machines['machine-1'];
        return (online = false) => {
            storage.__setState({ machines: { ...storage.getState().machines, 'machine-1': online ? onlineMachine
                : { ...onlineMachine, active: false, presenceProtocolVersion: 1 } } });
        };
    }

    /** What the Voice bar and card say about the failed call. */
    async function presentFailure(snapshot: VoiceSessionSnapshot) {
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        return projectVoiceAttemptPresentation({
            ...snapshot, attemptId: 'interrupted-reply', ended: false,
            control: resolveVoiceAttemptControl({ status: snapshot.status, startAdmitted: false, canStop: snapshot.canStop,
                muted: false, capturing: false, surfaceState: 'error', tone: 'error', sessionId: 's1', hasRecovery: true }),
            recoveryAction: snapshot.errorRecoveryAction ?? null,
            recoveryContext: { connectRecoveryTarget: { kind: 'default' }, runtimeRecoveryTarget: null,
                attemptSessionId: 's1', startSessionId: 's1', globalStartAuthorized: false },
            serviceTitle: 'Voice', agentTitle: null, agentMachineLabel: null, homeServerId: localVoiceHomeId,
        });
    }

    it.each([
        ['target_unavailable', true, true, 'settingsProviders.errors.machineOfflineTitle'],
        ['target_unavailable', true, false, 'settingsProviders.errors.machineOfflineTitle'],
        ['target_unavailable', false, true, 'settingsProviders.errors.machineOfflineTitle'],
        ['session_input_target_update_required', false, true, 'settingsProviders.errors.machineOfflineTitle'],
        ['session_input_target_update_required', false, 'later', 'settingsProviders.errors.machineOfflineTitle'],
        ['session_input_target_unavailable', false, 'later', 'settingsProviders.errors.machineOfflineTitle'],
        ['session_input_target_update_required', false, false, 'settingsVoice.local.machineErrors.provider_error'],
    ] as const)('keeps unsent Voice text on %s (diagnostic: %s, offline: %s)', async (code, diagnostic, offline, messageKey) => {
        const takeMachineOffline = await configureLocalSpeech('device');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { submitVoiceComposerText } = await import('@/voice/binding/submitVoiceComposerText');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { t } = await import('@/text');
        const account = captureActiveServerAccountScopeLifetime();
        if (!account) throw new Error('Expected the active Voice Account');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const target = { serverId: localVoiceHomeId, sessionId: 's1' };
        const unsubscribe = lifecycle.subscribe(() => setVoiceSessionSnapshot(lifecycle.getSnapshot(), null, {
            accountScope: account.scope, targetSessionAddress: lifecycle.getAttemptTargetSessionAddress(), conversationScope: null,
        }));
        try {
            await lifecycle.toggle(target);
            expect(lifecycle.getSnapshot(), JSON.stringify(lifecycle.getSnapshot())).toMatchObject({ status: 'connected', sessionId: 's1' });
            if (offline === true) takeMachineOffline();
            if (code !== 'target_unavailable') {
                localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({ code }, { status: 409 }));
            } else setLocalVoiceHttpResponder(request => {
                if (request.path !== `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}/execution-authorization`) return;
                const refusal = projectExternalActionHttpError(code, undefined, undefined, undefined,
                    undefined, diagnostic ? { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } : undefined);
                return Response.json(refusal.payload, { status: refusal.statusCode });
            });
            const result = await submitVoiceComposerText({ text: 'Keep my draft', accountScope: account.scope, isCurrent: account.isCurrent });
            if (offline === 'later') takeMachineOffline();
            const presentation = await presentFailure(lifecycle.getSnapshot());
            expect(presentation.failureTitle ?? presentation.failureMessage, JSON.stringify(lifecycle.getSnapshot())).toBe(t(messageKey));
            expect(presentation.failureMessage).toBe(t(messageKey));
            expect(result, readLocalVoiceHttpRequests().map(request => request.path).join(', '))
                .toEqual({ status: 'rejected', errorCode: offline === true || diagnostic ? 'machine_offline' : code,
                    message: offline === 'later' ? expect.any(String) : t(messageKey) });
            if (code === 'target_unavailable') expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
            await lifecycle.dispose();
        }
    });

    it('keeps listening after a failed speaking warm-up and shows the failure when speaking is used', async () => {
        await configureLocalSpeech();
        const warmReply = createDeferred<unknown>();
        const originalRpc = machineRpcWithServerScope.getMockImplementation();
        const failure = { ok: false, errorCode: 'model_not_installed', error: 'daemon_voice_inference_model_not_installed' };
        machineRpcWithServerScope.mockImplementation(request => {
            if (request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM) return warmReply.promise;
            if (request.method === RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START) return Promise.resolve(failure);
            return originalRpc?.(request);
        });
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'spoken-reply', text: 'A useful answer.' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });

        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM}`);
        warmReply.resolve(failure);
        // Give the rejected warm request and its capture error handler a turn to settle.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'recording', error: null });

        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Question', confidence: 0.9, segments: [] }] });
        await expect(localVoiceEngine.toggleLocalVoiceTurn('s1')).rejects.toMatchObject({ kind: 'tts_failed' });
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
        expect(voiceConversationRuntimeMachine.getSnapshot().error).toMatchObject({
            kind: 'tts_failed',
            reason: failure.error,
        });
    }, 60_000);

    it.each([
        ['computer disconnected', 'settingsProviders.errors.machineOfflineTitle'],
        ['speech stream closed before presence', 'settingsProviders.errors.machineOfflineTitle'],
        ['speech stream closed after presence', 'settingsProviders.errors.machineOfflineTitle'],
        ['computer disconnect was reported after the RPC failed', 'settingsProviders.errors.machineOfflineTitle'],
        ['computer disconnect was reported after the wrapped RPC failure', 'settingsProviders.errors.machineOfflineTitle'],
        ['Home disconnected', 'sidebarFooter.homeUnreachableTitle'],
        ['connection broke with the computer still online', 'settingsVoice.local.machineErrors.tts_failed'],
        ['speech provider failed', 'settingsVoice.local.machineErrors.tts_failed'],
    ] as const)('shows the reason after speech started and %s', async (failure, messageKey) => {
        const takeMachineOffline = await configureLocalSpeech();
        const { t } = await import('@/text');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { resolveHomeDisplayLabel } = await import('@/components/settings/server/homeDisplayName');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const originalRpc = machineRpcWithServerScope.getMockImplementation();
        const nextSegmentRequested = createDeferred<void>();
        const finishNextSegment = createDeferred<void>();
        let nextSegment = 0;
        machineRpcWithServerScope.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM) return { ok: true, models: [] };
            if (request.method === RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START) {
                const started = await originalRpc?.(request);
                return { ...started, segmentCount: 2 };
            }
            if (request.method !== RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT) return originalRpc?.(request);
            if (++nextSegment === 1) {
                const first = await originalRpc?.(request);
                return { ...first, event: { ...first.event, segmentCount: 2, isLastSegment: false } };
            }
            nextSegmentRequested.resolve();
            await finishNextSegment.promise;
            if (failure === 'speech provider failed') return { ok: false, errorCode: 'internal_error' };
            if (failure.startsWith('speech stream closed')) throw new Error('socket has been disconnected');
            if (failure === 'computer disconnect was reported after the wrapped RPC failure') {
                return { ok: false, errorCode: 'internal_error', error: 'daemon_voice_inference_internal_error',
                    failureCause: projectActionFailureCauseV1(new RpcError('socket disconnected', RPC_ERROR_CODES.OUTCOME_UNKNOWN), 'voice.runtime') };
            }
            throw new RpcError('socket has been disconnected', RPC_ERROR_CODES.OUTCOME_UNKNOWN);
        });
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'interrupted-reply', text: 'A useful answer.' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('encoded');
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Question', confidence: 0.9, segments: [] }] });
        const sending = localVoiceEngine.toggleLocalVoiceTurn('s1').catch((error: unknown) => error);
        try {
            await Promise.race([playback.started, sending.then(error => {
                throw new Error(JSON.stringify({ error: String(error), state: localVoiceEngine.getLocalVoiceState(),
                    methods: machineRpcWithServerScope.mock.calls.map(([request]) => request.method) }));
            })]);
            expect(localVoiceEngine.getLocalVoiceState().status).toBe('speaking');
            await Promise.race([nextSegmentRequested.promise, sending.then(() => { throw new Error('Reply finished before requesting the next segment'); })]);
            const latePresence = failure === 'speech stream closed before presence'
                || failure === 'computer disconnect was reported after the RPC failed'
                || failure === 'computer disconnect was reported after the wrapped RPC failure';
            if (!latePresence && failure !== 'connection broke with the computer still online' && failure !== 'speech provider failed') takeMachineOffline();
            if (failure === 'Home disconnected') (await getStorage()).__setState({ endpointStatus: 'offline' });
            finishNextSegment.resolve();
            playback();
            await sending;
            const readSnapshot = () => deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
            if (latePresence) {
                expect(readSnapshot()).toMatchObject({ errorCode: 'tts_failed' });
                expect(readSnapshot().errorMessage).not.toBe('machine_offline');
                takeMachineOffline();
            }
            const snapshot = readSnapshot();
            const presentation = await presentFailure(snapshot);
            const expected = messageKey === 'sidebarFooter.homeUnreachableTitle'
                ? t(messageKey, { home: resolveHomeDisplayLabel(getServerProfileById(localVoiceHomeId), localVoiceHomeId, localVoiceHomeId) })
                : t(messageKey);
            expect(presentation.failureMessage, JSON.stringify(snapshot)).toBe(expected);
            if (messageKey === 'settingsProviders.errors.machineOfflineTitle') {
                takeMachineOffline(true);
                expect((await presentFailure(readSnapshot())).failureMessage).toBe(expected);
            }
        } finally {
            playback();
            finishNextSegment.resolve();
            await localVoiceEngine.stopLocalVoiceSession();
            await sending;
        }
    });

    it.each([
        [RPC_ERROR_CODES.OUTCOME_UNKNOWN, 'settingsProviders.errors.machineOfflineTitle'],
        ['native_agent_privileged_effect_authority_unavailable', 'settingsProviders.errors.machineOfflineTitle'],
        [RPC_ERROR_CODES.METHOD_NOT_FOUND, null],
        [RPC_ERROR_CODES.FORBIDDEN, null],
        [RPC_ERROR_CODES.MACHINE_REACH_DENIED, null],
        ['model_not_installed', null],
        ['voice_missing', null],
    ] as const)('names the offline computer after the voice agent failed with %s', async (code, messageKey) => {
        const takeMachineOffline = await configureLocalSpeech('device', 'agent');
        const { t } = await import('@/text');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const originalRpc = sessionRpcWithServerScope.getMockImplementation();
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) throw new RpcError('no answer', code);
            return originalRpc?.(request);
        });
        const present = () => presentFailure(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot()));
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn('s1', 'Question')).rejects.toMatchObject({ rpcErrorCode: code });
        const before = (await present()).failureMessage;
        expect(before).not.toBe(t('settingsProviders.errors.machineOfflineTitle'));
        takeMachineOffline();
        expect((await present()).failureMessage).toBe(messageKey ? t(messageKey) : before);
    });

    it.each(['ready', 'unavailable'] as const)('reads a credit refusal through the selected output when it is %s', async output => {
        await configureLocalSpeech('device', 'agent');
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...voice, spokenReplies: 'always',
            providers: { ...voice.providers,
                local_conversation: { schemaVersion: 1, config: {
                    ...config, tts: { ...config.tts, provider: 'happier.voice.google/google-cloud-tts' },
                } },
                'happier.voice.google/google-cloud-tts': { schemaVersion: 2, config: {
                    voiceName: 'fr-FR-Wavenet-A', languageCode: 'fr-FR', format: 'mp3', speakingRate: 1, pitch: 0,
                } },
            },
        } } });
        const originalRpc = sessionRpcWithServerScope.getMockImplementation();
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) throw new RpcError('credits exhausted', 'billing_error');
            return originalRpc?.(request);
        });
        if (output === 'unavailable') {
            localVoiceSpeechOutputBoundary.speechSynthesizeRpc.mockResolvedValueOnce({ errorCode: 'provider_unavailable' });
        }
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { t } = await import('@/text');
        const credit = t('session.runtimeFailure.providerCreditRequired');
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn('s1', 'Question')).rejects.toMatchObject({ rpcErrorCode: 'billing_error' });

        const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
        expect((await presentFailure(snapshot)).failureMessage).toBe(credit);
        await vi.waitFor(() => expect(localVoiceSpeechOutputBoundary.speechSynthesizeRpc).toHaveBeenCalledWith(
            expect.objectContaining({ input: credit, target: { pluginId: 'happier.voice.google', localId: 'google-cloud-tts' } }),
        ));
        if (output === 'ready') {
            await vi.waitFor(() => expect(localVoiceSpeechOutputBoundary.encodedAudio.start).toHaveBeenCalled());
        } else {
            expect(localVoiceSpeechOutputBoundary.encodedAudio.start).not.toHaveBeenCalled();
        }
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
    });

    it.each(['End', 'fresh Start'] as const)('keeps finite synthesis visibly pending and drops its late audio after %s', async recovery => {
        const storage = await getStorage();
        const config = readLocalDirectVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_direct',
            executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...storage.getState().settings.voice.providers,
                local_direct: { schemaVersion: 1, config: { ...config,
                    stt: { ...config.stt, provider: 'device' },
                    tts: { ...config.tts, provider: 'happier.voice.google/google-cloud-tts', autoSpeakReplies: true, bargeInEnabled: true },
                } },
                'happier.voice.google/google-cloud-tts': { schemaVersion: 2, config: {
                    voiceName: 'en-US-Wavenet-D', languageCode: 'en-US', format: 'mp3', speakingRate: 1, pitch: 0,
                } },
            },
        } } });
        const synthesizing = createDeferred<void>();
        const synthesis = createDeferred<{ bytes: Uint8Array; mimeType: string }>();
        localVoiceSpeechOutputBoundary.speechSynthesizeRpc.mockImplementationOnce(() => {
            synthesizing.resolve(); return synthesis.promise;
        });
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'finite-reply', text: 'A useful answer.' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'question', confidence: 0.9, segments: [] }] });
        const sending = localVoiceEngine.toggleLocalVoiceTurn('s1').then(() => null, error => error);
        emitSpeechRecEvent('end', {});
        try {
            await synthesizing.promise;
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await vi.advanceTimersByTimeAsync(60_001);
            expect(voiceConversationRuntimeMachine.getSnapshot()).toMatchObject({ controlSessionId: 's1', state: 'thinking' });
            // The clock probe ends here; fresh native acquisition must retain
            // the real event-loop scheduling used by the transport boundary.
            vi.useRealTimers();
            if (recovery === 'End') {
                await localVoiceEngine.stopLocalVoiceSession();
                expect(localVoiceEngine.getLocalVoiceState().status).toBe('idle');
                expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
            } else {
                await localVoiceEngine.toggleLocalVoiceTurn('s1');
                expect(localVoiceEngine.getLocalVoiceState().status).toBe('recording');
            }
            synthesis.resolve({ bytes: new Uint8Array([1]), mimeType: 'audio/mpeg' });
            await sending;
            expect(localVoiceSpeechOutputBoundary.encodedAudio.start).not.toHaveBeenCalled();
            expect(localVoiceEngine.getLocalVoiceState().status).toBe(recovery === 'End' ? 'idle' : 'recording');
        } finally {
            vi.useRealTimers();
            synthesis.resolve({ bytes: new Uint8Array([1]), mimeType: 'audio/mpeg' });
            await sending;
            await localVoiceEngine.stopLocalVoiceSession();
        }
    });

    it('keeps newer Say playing when an already submitted direct reply arrives late', async () => {
        const storage = await getStorage();
        const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
        const config = readLocalDirectVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_direct',
            providers: { ...storage.getState().settings.voice.providers,
                local_direct: { schemaVersion: 1, config: { ...config,
                    stt: { ...config.stt, provider: 'device' },
                    tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
                } },
            },
        } } });
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'question', confidence: 0.9, segments: [] }] });
        const sending = localVoiceEngine.toggleLocalVoiceTurn('s1');
        const { executeVoiceSpeechAction } = await import('@/sync/ops/actions/voiceSpeechAction');
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        const playback = localVoiceSpeechOutputBoundary.holdNextPlayback('device');
        let saying: ReturnType<typeof executeVoiceSpeechAction> | undefined;
        try {
            await waitForLocalVoiceBoundaryEvent('pending-enqueue');
            saying = executeVoiceSpeechAction('ui.voice_global.say.start', { text: 'Keep the chosen readout.' });
            await playback.started;
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'late-direct-after-say', text: 'Keep this submitted reply in the transcript.' });
            await vi.waitFor(() => {
                expect(readStoredSessionMessages(storage.getState(), 's1').map(message => message.kind))
                    .toEqual(expect.arrayContaining(['user-text', 'agent-text']));
                expect(storage.getState().sessions.s1?.latestTurnStatus).toBe('completed');
                expect(storage.getState().sessions.s1?.sessionTurns?.turns)
                    .toEqual(expect.arrayContaining([expect.objectContaining({ status: 'completed' })]));
            });
            await sending;
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toEqual(['Keep the chosen readout.']);
            expect(localVoiceTtsController.readSay()).toBe('speaking');
            playback();
            await expect(saying).resolves.toEqual({ status: 'completed' });
        } finally {
            playback(); localVoiceTtsController.stopSay(); await saying;
            await localVoiceEngine.stopLocalVoiceSession(); await sending;
        }
    });

    it.each(['device', 'local_neural'] as const)('supports manual barge-in with the retained device producer after selecting %s STT', async (nextProvider) => {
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
                                autoSpeakReplies: true,
                                provider: 'device',
                                bargeInEnabled: true,
                            },
                        } },
                    },
                },
            },
        });

        const settings = storage.getState().settings;
        const onDoneRef: { current: (() => void) | undefined } = { current: undefined };
        const onStoppedRef: { current: (() => void) | undefined } = { current: undefined };
        expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
            onDoneRef.current = typeof opts?.onDone === 'function' ? (opts.onDone as () => void) : undefined;
            onStoppedRef.current = typeof opts?.onStopped === 'function' ? (opts.onStopped as () => void) : undefined;
            opts?.onStart?.();
        });
        expoSpeechStop.mockImplementation(() => {
            onStoppedRef.current?.();
        });

        localVoicePendingEnqueue.mockImplementation(async request => {
            // Restore the next producer only once Send has consumed and
            // submitted the incumbent device controller's buffered utterance.
            if (localVoicePendingEnqueue.mock.calls.length === 2) storage.__setState({ settings });
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: `m${localVoicePendingEnqueue.mock.calls.length}`, text: 'Hi there' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'first turn', confidence: 0.9, segments: [] }] });
        const sendTurnPromise = toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('end', {});

        await waitForVoiceStatus(() => getLocalVoiceState().status, 'speaking');
        expect(getLocalVoiceState().status).toBe('speaking');
        // Initial transcription and playback interruption monitoring each own
        // a native recognition start. Manual barge-in retains the live producer.
        expect(speechRecStart).toHaveBeenCalledTimes(2);

        emitSpeechRecEvent('result', { isFinal: false, results: [{ transcript: 'second turn', confidence: 0.9, segments: [] }] });
        const config = readLocalDirectVoiceSettings(settings.voice);
        storage.__setState({ settings: { ...settings, voice: { ...settings.voice, providers: {
            ...settings.voice.providers,
            local_direct: { schemaVersion: 1, config: { ...config, stt: { ...config.stt, provider: nextProvider } } },
        } } } });
        await toggleLocalVoiceTurn('s1');
        await sendTurnPromise;

        expect(expoSpeechStop).toHaveBeenCalledTimes(1);
        expect(getLocalVoiceState().status).toBe('recording');
        expect(speechRecStart).toHaveBeenCalledTimes(2);
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'second turn', confidence: 0.9, segments: [] }] });
        const secondTurn = toggleLocalVoiceTurn('s1');
        await waitForLocalVoiceBoundaryEvent('pending-enqueue', 2);
        expect(localVoicePendingEnqueue.mock.calls[1]?.[0]).toMatchObject({ sessionId: 's1', body: {
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'second turn' } } },
        } });
        await waitForVoiceStatus(() => getLocalVoiceState().status, 'speaking');
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2);
        onDoneRef.current?.();
        await secondTurn;
    });

    it('does not interrupt speaking when barge-in is disabled', async () => {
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
                                autoSpeakReplies: true,
                                provider: 'device',
                                bargeInEnabled: false,
                            },
                        } },
                    },
                },
            },
        });

        const onDoneRef: { current: (() => void) | undefined } = { current: undefined };
        const onStoppedRef: { current: (() => void) | undefined } = { current: undefined };
        expoSpeechSpeak.mockImplementation((_text: string, opts: any) => {
            onDoneRef.current = typeof opts?.onDone === 'function' ? (opts.onDone as () => void) : undefined;
            onStoppedRef.current = typeof opts?.onStopped === 'function' ? (opts.onStopped as () => void) : undefined;
            opts?.onStart?.();
        });
        expoSpeechStop.mockImplementation(() => {
            onStoppedRef.current?.();
        });

        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'm1', text: 'Hi there' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'first turn', confidence: 0.9, segments: [] }] });
        const sendTurnPromise = toggleLocalVoiceTurn('s1');
        emitSpeechRecEvent('end', {});

        await waitForVoiceStatus(() => getLocalVoiceState().status, 'speaking');
        expect(getLocalVoiceState().status).toBe('speaking');

        await toggleLocalVoiceTurn('s1');

        expect(expoSpeechStop).not.toHaveBeenCalled();
        expect(speechRecStart).toHaveBeenCalledTimes(1);
        expect(getLocalVoiceState().status).toBe('speaking');

        onDoneRef.current?.();
        await sendTurnPromise;
    });

    it.each([false, true])('acquires a missing recorded-audio producer after manual interruption and preserves startup failure recovery (fails=%s)', async fails => {
        const storage = await getStorage();
        const config = readLocalDirectVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: {
            ...storage.getState().settings.voice, providerId: 'local_direct', providers: {
                ...storage.getState().settings.voice.providers,
                local_direct: { schemaVersion: 1, config: { ...config,
                    stt: { ...config.stt, provider: 'happier.voice.openai-compat/stt' },
                    tts: { ...config.tts, provider: 'device', autoSpeakReplies: true, bargeInEnabled: true },
                } },
            },
        } } });
        let stopPlayback: (() => void) | undefined;
        expoSpeechSpeak.mockImplementation((_text, options) => {
            stopPlayback = options.onStopped;
            options.onStart?.();
        });
        expoSpeechStop.mockImplementation(() => stopPlayback?.());
        localVoiceSpeechTranscription.mockResolvedValueOnce('first turn');
        localVoicePendingEnqueue.mockImplementationOnce(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'recorded-reply', text: 'Hi there' });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        await localVoiceEngine.toggleLocalVoiceTurn('s1');
        const sentTurn = localVoiceEngine.toggleLocalVoiceTurn('s1');
        await waitForVoiceStatus(() => localVoiceEngine.getLocalVoiceState().status, 'speaking');
        if (fails) setNextRecorderPrepareError(new Error('manual rearm preparation failed'));
        const interrupted = localVoiceEngine.toggleLocalVoiceTurn('s1');
        if (fails) {
            await expect(interrupted).rejects.toThrow('manual rearm preparation failed');
            expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'idle', error: 'recording_start_failed' });
            // Failed startup releases the same admission so a fresh Start can recover.
            await localVoiceEngine.toggleLocalVoiceTurn('s1');
        } else {
            await interrupted;
        }
        await sentTurn;
        expect(expoSpeechStop).toHaveBeenCalledTimes(1);
        expect(localVoiceEngine.getLocalVoiceState().status).toBe('recording');
    });

    it('does not auto-speak when sending fails', async () => {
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
                                provider: 'happier.voice.openai-compat/tts',
                            },
                        } },
                    },
                },
            },
        });

        localVoiceSpeechTranscription.mockResolvedValueOnce('hello world');

        localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_invalid' }, { status: 400 }));

        const { toggleLocalVoiceTurn } = localVoiceEngine;
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).rejects.toBeInstanceOf(Error);

        expect(localVoiceSpeechTranscription).toHaveBeenCalledTimes(1);
        // The selected TTS is daemon-synthesized; device speech alone could never observe it.
        expect(localVoiceSpeechOutputBoundary.speechSynthesizeRpc).not.toHaveBeenCalled();
        expect(expoSpeechSpeak).not.toHaveBeenCalled();
        expect(localVoiceEngine.getLocalVoiceState()).toMatchObject({ status: 'idle', error: 'session_input_invalid' });
    });

});
