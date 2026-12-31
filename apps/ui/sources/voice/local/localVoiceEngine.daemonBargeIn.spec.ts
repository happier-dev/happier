import { createConnection, createServer } from 'node:net';
import { createElement } from 'react';
import { installBrowserAudioRecorderBoundary, loadExpoWebAudioRecorder } from '@/dev/testkit/harness/browserAudioRecorder';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
    DaemonVoiceInferenceSttStreamChunkRequestSchema,
    DaemonVoiceInferenceSttStreamFinishRequestSchema,
    DaemonVoiceInferenceSttStreamStartRequestSchema,
    type DaemonVoiceInferenceSttStreamEvent,
} from '@happier-dev/protocol/daemon/voiceInference';
import { ExecutionRunTurnStreamStartRequestSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS } from '@/voice/adapters/local/settings';
import { selectVoiceTranscriptEntriesForConversationSession } from '@/voice/transcript/voiceTranscriptSelectors';
import {
    installVoiceWebRtcBrowserBoundary,
    TestVoiceAudioContext,
} from '@/dev/testkit/harness/voiceWebRtcHarness';

import {
    acknowledgeLocalVoicePendingEnqueue,
    emitSpeechRecEvent,
    speechRecStart,
    speechRecStop,
    getStorage,
    loadLocalVoiceEngineWithCompatState,
    localVoicePendingEnqueue,
    localVoiceHomeId,
    machineRpcWithServerScope,
    publishLocalVoiceAssistantMessage,
    publishLocalVoiceSubmittedUserMessage,
    registerLocalVoiceEngineHarnessHooks,
    setPlatformOs,
    sessionRpcWithServerScope,
    warmLocalVoiceEngineHarnessGraph,
} from './localVoiceEngine.testHarness';

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/voice/runtime/mic/createLiveMicSession', () => import('@/voice/runtime/mic/createLiveMicSession.web'));
vi.mock('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture', () => import('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture.web'));
vi.mock('@/voice/runtime/daemonInference/resolveDaemonSpeechPcmCaptureAvailability',
    () => import('@/voice/runtime/daemonInference/resolveDaemonSpeechPcmCaptureAvailability.web'));
vi.mock('@/voice/runtime/input/WebVadController', () => import('@/voice/runtime/input/WebVadController.web'));

type VadOptions = Parameters<typeof import('@ricky0123/vad-web').MicVAD.new>[0];
const vad = vi.hoisted(() => ({ options: undefined as VadOptions, stream: undefined as MediaStream | undefined }));

// This substitutes the browser-loaded model. Its callbacks still go through the
// actual VAD policy, daemon capture, engine and playback ownership.
vi.mock('@/voice/runtime/input/loadWebVad.web', () => ({
    loadWebVad: async () => ({
        assetBaseUrl: '/voice-vad/',
        MicVAD: {
            new: async (options: VadOptions) => ({
                start: async () => {
                    vad.stream = await options?.getStream?.();
                    vad.options = options;
                },
                destroy: async () => {},
            }),
        },
    }),
}));

const restoreModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(restoreModuleLoader);

const REPLY = 'The weather today is sunny and warm outside right now.';
const PARTIAL = 'Please cancel that and call';
const FINAL = 'Please cancel that and call my mother instead now.';

describe('browser playback interrupted by daemon recognition', () => {
    registerLocalVoiceEngineHarnessHooks();
    let browser: ReturnType<typeof installVoiceWebRtcBrowserBoundary> | undefined;

    afterEach(async () => {
        vi.useRealTimers();
        const { stopLocalVoiceSession } = await import('./localVoiceEngine');
        await stopLocalVoiceSession();
        (await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine')).voiceConversationRuntimeMachine.reset();
        (await import('@/voice/output/webAudioContext')).resetWebAudioContextForTests();
        browser?.restore();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vad.options = undefined;
        vad.stream = undefined;
    });

    async function prepareBrowserLocalVoice(handsFree: boolean, holdFirstReply: boolean, recorded = false) {
        setPlatformOs('web');
        const context = Object.assign(new TestVoiceAudioContext(), {
            decodeAudioData: async () => ({ duration: 20 }),
        });
        browser = installVoiceWebRtcBrowserBoundary();
        vi.stubGlobal('AudioContext', class { constructor() { return context; } });
        vi.stubGlobal('window', globalThis);
        const storage = await getStorage();
        const config = readLocalConversationVoiceSettings(storage.getState().settings.voice);
        storage.__setState({ settings: {
            ...storage.getState().settings,
            voice: {
                ...storage.getState().settings.voice,
                providerId: 'local_conversation',
                executionMachine: { mode: 'fixed', machineId: 'machine-1' },
                spokenReplies: 'always',
                providers: {
                    ...storage.getState().settings.voice.providers,
                    local_conversation: { schemaVersion: 1, config: {
                        ...config,
                        conversationMode: 'direct_session',
                        handsFree: { enabled: handsFree, endpointing: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS },
                        stt: { ...config.stt, provider: 'local_neural', localNeural: {
                            assetId: recorded
                                ? 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'
                                : 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
                            language: 'en', execution: 'daemon',
                        } },
                        tts: { ...config.tts, provider: 'local_neural', autoSpeakReplies: true, bargeInEnabled: true,
                            localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                                voiceId: 'af_heart', speed: 1, execution: 'daemon' } },
                    } },
                },
            },
        } });

        let stream = 0;
        let heard = '';
        let committed: string[] = [];
        let recognition: ((seq: number) => DaemonVoiceInferenceSttStreamEvent) | undefined;
        const finishedAt: number[] = [];
        const receivedChunks = vi.fn();
        const originalRpc = machineRpcWithServerScope.getMockImplementation();
        machineRpcWithServerScope.mockImplementation(async request => {
            const { method, payload } = request;
            switch (method) {
                case RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM:
                    return { ok: true, models: [] };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START: {
                    const { requestId } = DaemonVoiceInferenceSttStreamStartRequestSchema.parse(payload);
                    heard = '';
                    committed = [];
                    return { ok: true, requestId, streamId: `test-stt-${++stream}`, generation: 1,
                        ackSeq: -1, format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT };
                }
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK: {
                    const { streamId, generation, seq } = DaemonVoiceInferenceSttStreamChunkRequestSchema.parse(payload);
                    const event = recognition?.(seq);
                    recognition = undefined;
                    if (event?.type === 'endpoint') {
                        // The daemon resets the recognizer at an endpoint but returns all committed segments at finish.
                        committed.push(event.transcript);
                        heard = '';
                    } else if (event) heard = event.text;
                    receivedChunks(seq);
                    return { ok: true, streamId, generation, ackSeq: seq, events: event ? [event] : [] };
                }
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH: {
                    const { streamId, generation, finalSeq: ackSeq } = DaemonVoiceInferenceSttStreamFinishRequestSchema.parse(payload);
                    finishedAt.push(Date.now());
                    return { ok: true, streamId, generation, ackSeq, finalText: [...committed, heard].filter(Boolean).join(' '),
                        language: 'en', modelPackId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', events: [] };
                }
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL:
                    return { ok: true, ...payload };
                default:
                    return originalRpc?.(request);
            }
        });
        const publishFirstReply = () => publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'm1', text: REPLY });
        localVoicePendingEnqueue.mockImplementation(async request => {
            await publishLocalVoiceSubmittedUserMessage(request);
            if (!holdFirstReply && localVoicePendingEnqueue.mock.calls.length === 1) {
                await publishFirstReply();
            }
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        const frame = async (result: typeof recognition) => {
            const count = receivedChunks.mock.calls.length;
            recognition = result;
            context.emitInput(new Float32Array(481).fill(0.25));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(receivedChunks.mock.calls.length).toBeGreaterThan(count);
        };
        return { context, frame, finishedAt, publishFirstReply, receivedChunks };
    }

    async function startReply(handsFree = true, holdFirstReply = false) {
        const { context, frame, finishedAt, publishFirstReply } = await prepareBrowserLocalVoice(handsFree, holdFirstReply);
        const engine = await loadLocalVoiceEngineWithCompatState();
        await engine.toggleLocalVoiceTurn('s1');
        const turn = holdFirstReply
            ? frame(seq => ({ type: 'endpoint', seq, transcript: 'What is the forecast?', reason: 'vad' }))
            : engine.sendLocalVoiceAgentTextTurn('s1', 'What is the forecast?');
        await vi.waitFor(() => {
            expect(engine.getLocalVoiceState().status).toBe(holdFirstReply ? 'sending' : 'speaking');
            expect(context.processor.onaudioprocess, JSON.stringify({
                state: engine.getLocalVoiceState(),
                media: browser?.micTracks.length,
                contexts: context.createMediaStreamSource.mock.calls.length,
                rpc: machineRpcWithServerScope.mock.calls.map(([request]) => request.method),
            })).toBeTypeOf('function');
        }, { timeout: 5000 });
        const source = context.sources.find(source => source.start.mock.calls[0]?.length === 2)!;
        if (!holdFirstReply) expect(source).toBeDefined();
        await vi.waitFor(() => expect(vad.options?.onSpeechStart).toBeTypeOf('function'));
        if (handsFree) {
            expect(vad.options).toMatchObject({
                minSpeechMs: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs,
                redemptionMs: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs,
            });
        }
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let lastElapsedMs = 0;
        const setTime = async (elapsedMs: number) => {
            clock.mockReturnValue(now + elapsedMs);
            context.currentTime = elapsedMs / 1000;
            const advanceMs = elapsedMs - lastElapsedMs;
            lastElapsedMs = elapsedMs;
            await vi.advanceTimersByTimeAsync(advanceMs);
        };
        return { engine, turn, source, context, now, setTime, frame, finishedAt, publishFirstReply,
            sharedStream: browser!.micStream, micTrack: browser!.micTrack };
    }

    it.each(['recorded', 'streaming'] as const)('releases the Local microphone during private entry with %s recognition', async (recognition) => {
        const recorded = recognition === 'recorded';
        const { context, frame, receivedChunks, finishedAt } = await prepareBrowserLocalVoice(true, false, recorded);
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        const { renderScreen } = await import('@/dev/testkit');
        const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
        const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        await (await import('@/sync/api/capabilities/serverFeaturesClient')).getServerFeaturesSnapshot();
        registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');

        const target = { serverId: localVoiceHomeId, sessionId: 's1' };
        const { AudioModule, RecordingPresets } = await import('expo-audio');
        const restoreRecorder = recorded ? await (async () => {
            const webRecorder = await loadExpoWebAudioRecorder();
            const previousRecorder = Object.getOwnPropertyDescriptor(AudioModule, 'AudioRecorderWeb');
            const previousPreset = Object.getOwnPropertyDescriptor(RecordingPresets.HIGH_QUALITY, 'web');
            Object.defineProperty(AudioModule, 'AudioRecorderWeb', { configurable: true, value: webRecorder });
            Object.defineProperty(RecordingPresets.HIGH_QUALITY, 'web', {
                configurable: true, value: { mimeType: 'audio/webm' },
            });
            const boundary = installBrowserAudioRecorderBoundary({ uri: 'file:///tmp/rec.m4a' });
            return () => {
                if (previousRecorder) Object.defineProperty(AudioModule, 'AudioRecorderWeb', previousRecorder);
                else Reflect.deleteProperty(AudioModule, 'AudioRecorderWeb');
                if (previousPreset) Object.defineProperty(RecordingPresets.HIGH_QUALITY, 'web', previousPreset);
                else Reflect.deleteProperty(RecordingPresets.HIGH_QUALITY, 'web');
                boundary.restoreObjectURL();
            };
        })() : undefined;
        const recorderPause = recorded ? vi.spyOn(MediaRecorder.prototype, 'pause') : undefined;
        const recorderStop = recorded ? vi.spyOn(MediaRecorder.prototype, 'stop') : undefined;
        try {
            await lifecycle.toggle(target);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected' });
            expect(lifecycle.getSnapshot().micMuted).not.toBe(true);
            expect(browser!.micTrack).toMatchObject({ readyState: 'live', enabled: true });
            if (!recorded) {
                await frame(seq => ({ type: 'partial', seq, text: 'Unsubmitted words', isEndpoint: false, confidence: null }));
            }
            const publicFrames = receivedChunks.mock.calls.length;
            const form = await renderScreen(createElement(FieldTextInput, {
                value: '', onChangeText: () => {}, accessibilityLabel: 'Secret', secureTextEntry: true,
            }));
            try {
                await vi.waitFor(() => expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true }));
                if (recorded) {
                    const methods = machineRpcWithServerScope.mock.calls.map(([request]) => request.method);
                    expect.soft(methods).not.toContain(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT);
                    expect.soft(methods).not.toContain(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE);
                    expect.soft(recorderPause).not.toHaveBeenCalled();
                    expect.soft(recorderStop).toHaveBeenCalled();
                } else {
                    context.emitInput(new Float32Array(481).fill(0.25));
                    await new Promise<void>(resolve => setImmediate(resolve));
                    expect.soft(receivedChunks).toHaveBeenCalledTimes(publicFrames);
                    expect.soft(finishedAt).toHaveLength(0);
                }
                expect.soft(localVoicePendingEnqueue).not.toHaveBeenCalled();
                expect.soft(browser!.micTrack.readyState).toBe('ended');
            } finally {
                await form.unmount();
            }
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            expect.soft(browser!.micTracks.every(track => track.readyState === 'ended')).toBe(true);
            await lifecycle.setMuted(lifecycle.getSnapshot().sessionId!, false);
            expect(browser!.micTrack).toMatchObject({ readyState: 'live', enabled: true });
            if (!recorded) await frame(undefined);
        } finally {
            try {
                await lifecycle.stop(lifecycle.getSnapshot().sessionId ?? '');
                await lifecycle.dispose();
            } finally {
                restoreRecorder?.();
            }
        }
    });

    it('stops a playing reply for a hold and discards the cancelled input', async () => {
        const reply = await startReply();
        const hold = reply.engine.beginLocalVoiceHold('s1');
        expect(hold).not.toBeNull();
        expect(await hold!.ready).toBe(true);
        expect(reply.source.stop).toHaveBeenCalled();
        await reply.turn;
        await hold!.cancel();
        expect(reply.engine.getLocalVoiceState().sessionId).toBe('s1');
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
    });

    it('sends only Yes after speech interrupts the readout and a typed turn takes over', async () => {
        const reply = await startReply(false);
        await reply.setTime(1_000);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).toHaveBeenCalledTimes(1);
        await reply.frame(seq => ({ type: 'partial', seq, text: 'Wait a moment', isEndpoint: false, confidence: null }));
        await reply.setTime(3_100);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'Wait a moment', reason: 'vad' }));
        await reply.turn;
        expect(reply.source.stop).toHaveBeenCalled();
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();

        // The typed repeat has no audio reply. The admission still has its original duplex settings.
        const storage = await getStorage();
        const { settings } = storage.getState();
        storage.__setState({ settings: { ...settings, voice: { ...settings.voice, spokenReplies: 'off' } } });
        await reply.engine.sendLocalVoiceAgentTextTurn('s1', 'Read that again');
        await vi.waitFor(() => expect(reply.engine.getLocalVoiceState().status).toBe('recording'), { interval: 1 });

        await reply.setTime(5_000);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'Yes', reason: 'vad' }));
        const sent = reply.engine.commitLocalVoiceInput('s1');
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(3), { interval: 1 });
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: 'Yes' },
            }) } }),
        }));
        await reply.engine.stopLocalVoiceSession();
        await sent;
    }, 60_000);

    it('retains the daemon segment heard during thinking until the next spoken endpoint', async () => {
        const reply = await startReply(true, true);
        await reply.turn;
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledOnce(), { interval: 1 });
        await reply.setTime(2_000);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'What about tomorrow?', reason: 'vad' }));
        expect(reply.finishedAt).toHaveLength(1);
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();

        await reply.publishFirstReply();
        await vi.waitFor(() => expect(reply.engine.getLocalVoiceState().status).toBe('speaking'), { interval: 1 });
        reply.context.sources.at(-1)!.onended?.();
        await vi.waitFor(() => expect(reply.engine.getLocalVoiceState().status).toBe('recording'), { interval: 1 });
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();

        await reply.setTime(6_000);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'Will it rain?', reason: 'vad' }));
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: 'What about tomorrow? Will it rain?' },
            }) } }),
        }));
        expect(reply.finishedAt).toHaveLength(2);
    }, 60_000);

    it.each([
        { speechMs: 2100, endpointMs: 3750, partials: [
            [650, 'Please cancel that'], [2100, PARTIAL],
        ] },
        { speechMs: 6000, endpointMs: 7650, partials: [
            [650, 'Please cancel'], [2000, 'Please cancel that'], [3400, PARTIAL],
            [4900, 'Please cancel that and call my mother'], [6000, 'Please cancel that and call my mother instead'],
        ] },
    ] as const)('keeps playback paused through $speechMs ms of speech until the daemon endpoint', async ({ endpointMs, partials }) => {
        const reply = await startReply();
        const onsetMs = 1000;
        await reply.setTime(onsetMs);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).toHaveBeenCalledTimes(1);
        for (const [atMs, text] of partials) {
            await reply.setTime(onsetMs + atMs);
            await reply.frame(seq => ({ type: 'partial', seq, text, isEndpoint: false, confidence: null }));
        }
        await reply.setTime(onsetMs + endpointMs);
        expect(reply.finishedAt).toEqual([]);
        expect(reply.context.sources.at(-1)).toBe(reply.source);

        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: FINAL, reason: 'vad' }));
        await reply.turn;
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(reply.finishedAt.map(time => time - reply.now - onsetMs)).toEqual([endpointMs]);
        expect(reply.context.sources.at(-1)).toBe(reply.source);
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: FINAL },
            }) } }),
        }));
        const storage = await getStorage();
        const transcript = selectVoiceTranscriptEntriesForConversationSession(storage.getState(), 's1');
        expect(transcript.filter(entry => entry.kind === 'assistant').map(entry => entry.text)).toEqual([REPLY]);
        expect(vad.stream).toBe(reply.sharedStream);
    }, 60_000);

    it.each([
        ['no answer', 'machine_offline'],
        ['a recognition refusal', 'daemon_streaming_stt_pcm_chunk_failed'],
    ] as const)('names the offline computer when recognition ended with %s before it was known', async (failure, reason) => {
        const reply = await startReply();
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const answer = machineRpcWithServerScope.getMockImplementation();
        machineRpcWithServerScope.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK) return answer?.(request);
            if (failure === 'no answer') throw new RpcError('socket has been disconnected', RPC_ERROR_CODES.OUTCOME_UNKNOWN);
            return { ok: false, errorCode: 'runtime_unavailable', error: 'daemon_voice_inference_runtime_unavailable' };
        });
        reply.context.emitInput(new Float32Array(481).fill(0.25));
        await vi.waitFor(() => expect(voiceConversationRuntimeMachine.getSnapshot().error)
            .toMatchObject({ kind: 'provider_error', reason: 'daemon_streaming_stt_pcm_chunk_failed' }), { interval: 1 });
        const storage = await getStorage();
        storage.__setState({ machines: { ...storage.getState().machines,
            'machine-1': { ...storage.getState().machines['machine-1'], active: false, presenceProtocolVersion: 1 } } });
        expect(voiceConversationRuntimeMachine.getSnapshot().error?.reason).toBe(reason);
        await reply.engine.stopLocalVoiceSession();
        await reply.turn.catch(() => {});
    }, 60_000);

    const outageCases = (['direct_session', 'agent'] as const).flatMap(mode =>
        (['listening', 'thinking', 'speaking', 'warm-up'] as const).flatMap(phase =>
            (['before', 'after'] as const).map(offline => ({ mode, phase, offline }))));

    it.each(outageCases)('settles $mode $phase when presence changes $offline the transport fails', async ({ mode, phase, offline }) => {
        const agentThinking = mode === 'agent' && phase === 'thinking';
        setPlatformOs(agentThinking ? 'ios' : 'web');
        if (agentThinking) {
            speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
            speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        }
        const context = Object.assign(new TestVoiceAudioContext(), { decodeAudioData: async () => ({ duration: 20 }) });
        browser = installVoiceWebRtcBrowserBoundary();
        vi.stubGlobal('AudioContext', class { constructor() { return context; } });
        vi.stubGlobal('window', globalThis);
        const { createDeferred } = await import('@/dev/testkit');
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        const { t } = await import('@/text');
        const store = await getStorage();
        const state = store.getState();
        const originalMachine = state.machines['machine-1'];
        const publishPresence = (online: boolean) => store.__setState({
            machines: { ...store.getState().machines,
                'machine-1': { ...originalMachine, active: online, presenceProtocolVersion: 1 } },
        });
        const config = readLocalConversationVoiceSettings(state.settings.voice);
        store.__setState({ settings: { ...state.settings, voice: {
            ...state.settings.voice, providerId: 'local_conversation', spokenReplies: 'always',
            welcome: { ...state.settings.voice.welcome, enabled: false },
            executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...state.settings.voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: mode,
                handsFree: { enabled: true, endpointing: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS },
                stt: { ...config.stt, provider: agentThinking ? 'device' : 'local_neural', localNeural: {
                    assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', language: 'en', execution: 'daemon',
                } },
                tts: { ...config.tts, provider: 'local_neural', autoSpeakReplies: true,
                    localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                        voiceId: 'af_heart', speed: 1, execution: 'daemon' } },
            } } },
        } } });
        let transportEntered = false;
        const stop = createDeferred<void>();
        // Only the wire is replaced. A request remains in flight until the remote socket closes.
        const carrier = createServer(socket => {
            socket.once('data', () => { transportEntered = true; });
            void stop.promise.then(() => socket.destroy());
        });
        let port = 0;
        const stopTransport = (): Promise<never> => new Promise((_, reject) => {
            const socket = createConnection({ host: '127.0.0.1', port }, () => socket.write('voice operation'));
            socket.once('error', reject);
            socket.once('close', () => reject(new Error('socket has been disconnected')));
        });
        let segment = 0;
        const machineRpc = machineRpcWithServerScope.getMockImplementation();
        machineRpcWithServerScope.mockImplementation(async request => {
            const { method, payload } = request;
            switch (method) {
                case RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM:
                    return phase === 'warm-up' ? stopTransport() : { ok: true, models: [] };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START: {
                    const { requestId } = DaemonVoiceInferenceSttStreamStartRequestSchema.parse(payload);
                    return { ok: true, requestId, streamId: 'outage-listening', generation: 1,
                        ackSeq: -1, format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT };
                }
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK:
                    return stopTransport();
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL:
                    return { ok: true, ...payload };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START:
                    return { ...await machineRpc?.(request), segmentCount: 2 };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT: {
                    if (++segment > 1) return stopTransport();
                    const first = await machineRpc?.(request);
                    return { ...first, event: { ...first.event, segmentCount: 2, isLastSegment: false } };
                }
                default:
                    return machineRpc?.(request);
            }
        });
        const sessionRpc = sessionRpcWithServerScope.getMockImplementation();
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (agentThinking && (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2)) {
                const input = ExecutionRunTurnStreamStartRequestSchema.parse(request.payload);
                if (input.message.includes('A question')) return stopTransport();
            }
            return sessionRpc?.(request);
        });
        localVoicePendingEnqueue.mockImplementation(async request => {
            if (mode === 'direct_session' && phase === 'thinking') {
                // Home translates loss of the Session's computer into the typed write refusal.
                return stopTransport().catch(() => Response.json({ code: 'session_input_target_unavailable' }, { status: 409 }));
            }
            await publishLocalVoiceSubmittedUserMessage(request);
            await publishLocalVoiceAssistantMessage({ sessionId: 's1', id: 'outage-reply', text: REPLY });
            return acknowledgeLocalVoicePendingEnqueue(request);
        });
        const engine = await loadLocalVoiceEngineWithCompatState();
        await new Promise<void>((resolve, reject) => {
            carrier.once('error', reject);
            carrier.listen(0, '127.0.0.1', resolve);
        });
        const address = carrier.address();
        if (!address || typeof address === 'string') throw new Error('Missing Voice test transport port');
        port = address.port;
        const started = engine.toggleLocalVoiceTurn('s1');
        let turn: Promise<unknown> | undefined;
        const current = () => voiceConversationRuntimeMachine.getSnapshot();
        const failureMessage = () => {
            const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', current());
            return projectVoiceAttemptPresentation({
                ...snapshot, attemptId: 'stopped-voice-transport', ended: false,
                control: resolveVoiceAttemptControl({ status: snapshot.status, startAdmitted: false, canStop: snapshot.canStop,
                    muted: false, capturing: false, surfaceState: 'error', tone: 'error', sessionId: 's1', hasRecovery: true }),
                recoveryAction: snapshot.errorRecoveryAction ?? null,
                recoveryContext: { connectRecoveryTarget: { kind: 'default' }, runtimeRecoveryTarget: null,
                    attemptSessionId: 's1', startSessionId: 's1', globalStartAuthorized: false },
                serviceTitle: 'Voice', agentTitle: null, agentMachineLabel: null,
            }).failureMessage;
        };
        const offlineMessage = t('settingsProviders.errors.machineOfflineTitle');
        try {
            await started;
            if (phase !== 'warm-up') {
                if (agentThinking) await vi.waitFor(() => expect(current().state, current().error?.reason).toBe('listening'));
                if (phase === 'listening') {
                    await vi.waitFor(() => expect(current().state).toBe('listening'));
                    context.emitInput(new Float32Array(481).fill(0.25));
                } else {
                    turn = engine.sendLocalVoiceAgentTextTurn('s1', 'A question').catch(error => error);
                }
            }
            await vi.waitFor(() => {
                expect(transportEntered).toBe(true);
                if (phase !== 'warm-up') expect(current().state, current().error?.reason).toBe(phase);
            });
            if (offline === 'before') publishPresence(false);
            stop.resolve();
            await vi.waitFor(() => expect(current().error).toBeTruthy());
            if (offline === 'after') {
                expect(failureMessage()).not.toBe(offlineMessage);
                publishPresence(false);
            }
            expect(failureMessage()).toBe(offlineMessage);
            publishPresence(true);
            expect(failureMessage()).toBe(offlineMessage);
        } finally {
            stop.resolve();
            await started.catch(() => {});
            await engine.stopLocalVoiceSession();
            await turn;
            await new Promise<void>(resolve => carrier.close(() => resolve()));
        }
    }, 60_000);

    it('protects the opening and resumes retained audio when muted', async () => {
        const reply = await startReply();
        await reply.setTime(300);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).not.toHaveBeenCalled();

        await reply.setTime(1200);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).toHaveBeenCalledTimes(1);
        await reply.engine.setLocalVoiceMuted('s1', true);
        const afterMute = reply.context.sources.at(-1)!;
        expect(afterMute).not.toBe(reply.source);
        expect(afterMute.start).toHaveBeenCalledWith(0, 1.2);
        expect(reply.engine.getLocalVoiceState().status).toBe('speaking');
        expect(reply.finishedAt).toEqual([]);
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        afterMute.onended?.();
        await reply.turn;
    }, 60_000);

    it('starts empty at Unmute after Mute broke off the beginning of a sentence', async () => {
        const reply = await startReply();
        await reply.setTime(1200);
        vad.options?.onSpeechStart?.();
        await reply.frame(seq => ({ type: 'partial', seq, text: 'Please', isEndpoint: false, confidence: null }));
        await reply.engine.setLocalVoiceMuted('s1', true);
        reply.context.sources.at(-1)!.onended?.();
        await reply.turn;
        await vi.waitFor(() => expect(reply.engine.getLocalVoiceState().status).toBe('recording'), { interval: 1 });

        await reply.engine.setLocalVoiceMuted('s1', false);
        // The computer reports the end of silence too, without any words.
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: '', reason: 'vad' }));
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: FINAL, reason: 'vad' }));
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: FINAL },
            }) } }),
        }));
    }, 60_000);

    it('still sends a sentence that was complete before Mute', async () => {
        const reply = await startReply();
        await reply.setTime(1200);
        vad.options?.onSpeechStart?.();
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: FINAL, reason: 'vad' }));
        await reply.engine.setLocalVoiceMuted('s1', true);
        await reply.turn;
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: FINAL },
            }) } }),
        }));
    }, 60_000);

    it.each(['End', 'microphone loss'] as const)('does not restart paused audio after %s', async (exit) => {
        const reply = await startReply();
        await reply.setTime(1000);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).toHaveBeenCalledTimes(1);
        const playbackStarts = () => reply.context.sources.flatMap(source => source.start.mock.calls);
        const startsBeforeExit = playbackStarts().length;

        if (exit === 'End') {
            await reply.engine.stopLocalVoiceSession();
            expect(reply.engine.getLocalVoiceState().status).toBe('idle');
        } else {
            reply.micTrack.dispatchEvent(new Event('ended'));
            await vi.waitFor(() => expect(reply.engine.getLocalVoiceState().error).toBe('web_mic_track_ended'));
        }

        expect(reply.micTrack.readyState).toBe('ended');
        expect(playbackStarts()).toHaveLength(startsBeforeExit);
        await reply.turn;
    }, 60_000);

    it.each(['noise', 'echo'] as const)('resumes in place after the budget for %s', async (input) => {
        const reply = await startReply();
        await reply.setTime(1000);
        vad.options?.onSpeechStart?.();
        expect(reply.source.stop).toHaveBeenCalledTimes(1);
        if (input === 'echo') {
            await reply.setTime(3500);
            await reply.frame(seq => ({ type: 'partial', seq, text: REPLY, isEndpoint: false, confidence: null }));
        }
        await reply.setTime(3999);
        expect(reply.context.sources.at(-1)).toBe(reply.source);
        await reply.setTime(4000);
        const resumed = reply.context.sources.at(-1)!;
        expect(resumed).not.toBe(reply.source);
        expect(resumed.start).toHaveBeenCalledWith(0, 1);
        expect(reply.finishedAt).toEqual([]);
        expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        resumed.onended?.();
        await reply.turn;
    }, 60_000);

    it('leaves capture with the daemon when browser VAD reports the end of real speech', async () => {
        const reply = await startReply();
        await reply.setTime(1000);
        vad.options?.onSpeechStart?.();
        await reply.setTime(3100);
        await reply.frame(seq => ({ type: 'partial', seq, text: PARTIAL, isEndpoint: false, confidence: null }));
        await reply.setTime(8100);
        vad.options?.onSpeechEnd?.(new Float32Array(0));
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reply.finishedAt).toEqual([]);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: FINAL, reason: 'vad' }));
        await reply.turn;
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(reply.finishedAt.map(time => time - reply.now)).toEqual([8100]);
    }, 60_000);
});
