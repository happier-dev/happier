import { createConnection, createServer } from 'node:net';
import { createElement } from 'react';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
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
import {
    DaemonVoiceInferenceSttTranscribeRequestSchema,
    DaemonVoiceInferenceSttUploadChunkRequestSchema,
} from '@happier-dev/protocol/daemon/voiceInference';
import { decodeBase64 } from '@/encryption/base64';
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
    fileDelete,
    loadLocalVoiceEngineWithCompatState,
    localVoicePendingEnqueue,
    localVoiceModelPackFilesystem,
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
const vad = vi.hoisted(() => ({
    options: undefined as VadOptions,
    stream: undefined as MediaStream | undefined,
    pendingSpeech: undefined as Float32Array<ArrayBuffer> | undefined,
    hear: undefined as ((isSpeech: number, frame: Float32Array<ArrayBuffer>) => Promise<void>) | undefined,
}));

// This substitutes the browser-loaded model. Its callbacks still go through the
// actual VAD policy, daemon capture, engine and playback ownership.
vi.mock('@/voice/runtime/input/loadWebVad.web', () => ({
    loadWebVad: async () => ({
        assetBaseUrl: '/voice-vad/',
        MicVAD: {
            new: async (options: VadOptions) => {
                // The package's own segmentation decides which utterance is long enough.
                const { FrameProcessor, Message, getDefaultRealTimeVADOptions } = await import('@ricky0123/vad-web');
                let isSpeech = 0;
                const vadOptions = {
                    ...getDefaultRealTimeVADOptions('v5'),
                    positiveSpeechThreshold: 0.5,
                    negativeSpeechThreshold: 0.25,
                    ...options,
                };
                const segmentation = new FrameProcessor(async () => ({ isSpeech, notSpeech: 1 - isSpeech }), () => {},
                    vadOptions, 32);
                return {
                    options: vadOptions,
                    setOptions: segmentation.setOptions,
                    start: async () => {
                        vad.stream = await options?.getStream?.();
                        vad.options = options;
                        segmentation.resume();
                        vad.hear = async (strength, frame) => {
                            isSpeech = strength;
                            await segmentation.process(frame, event => {
                                if (event.msg === Message.FrameProcessed) void options?.onFrameProcessed?.(event.probs, event.frame);
                                else if (event.msg === Message.SpeechStart) void options?.onSpeechStart?.();
                                else if (event.msg === Message.SpeechEnd) void options?.onSpeechEnd?.(event.audio);
                                else if (event.msg === Message.VADMisfire) void options?.onVADMisfire?.();
                            });
                        };
                    },
                    pause: async () => {
                        const samples = vad.pendingSpeech;
                        vad.pendingSpeech = undefined;
                        if (options?.submitUserSpeechOnPause && samples) options.onSpeechEnd?.(samples);
                    },
                    destroy: async () => {},
                };
            },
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
        vad.pendingSpeech = undefined;
        vad.hear = undefined;
    });

    async function prepareBrowserLocalVoice(handsFree: boolean, holdFirstReply: boolean, recorded = false, bargeInEnabled = true) {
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
                        tts: { ...config.tts, provider: 'local_neural', autoSpeakReplies: true, bargeInEnabled,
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

    async function installRecordedBrowserMicrophone(uri = 'file:///tmp/rec.m4a') {
        const { AudioModule, RecordingPresets } = await import('expo-audio');
        const webRecorder = await loadExpoWebAudioRecorder();
        const previousRecorder = Object.getOwnPropertyDescriptor(AudioModule, 'AudioRecorderWeb');
        const previousPreset = Object.getOwnPropertyDescriptor(RecordingPresets.HIGH_QUALITY, 'web');
        Object.defineProperty(AudioModule, 'AudioRecorderWeb', { configurable: true, value: webRecorder });
        Object.defineProperty(RecordingPresets.HIGH_QUALITY, 'web', {
            configurable: true, value: { mimeType: 'audio/webm' },
        });
        const boundary = installBrowserAudioRecorderBoundary({
            uri,
            onStop: () => localVoiceModelPackFilesystem.files.set(uri, new Uint8Array([1, 2, 3])),
        });
        return () => {
            if (previousRecorder) Object.defineProperty(AudioModule, 'AudioRecorderWeb', previousRecorder);
            else Reflect.deleteProperty(AudioModule, 'AudioRecorderWeb');
            if (previousPreset) Object.defineProperty(RecordingPresets.HIGH_QUALITY, 'web', previousPreset);
            else Reflect.deleteProperty(RecordingPresets.HIGH_QUALITY, 'web');
            boundary.restoreObjectURL();
        };
    }

    it.each(['recorded', 'streaming'] as const)('releases the Local microphone during private entry with %s recognition', async (recognition) => {
        const recorded = recognition === 'recorded';
        const { context, frame, receivedChunks, finishedAt } = await prepareBrowserLocalVoice(true, false, recorded, !recorded);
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
        const restoreRecorder = recorded ? await installRecordedBrowserMicrophone() : undefined;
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

    it.each(['speech', 'echo', 'cough', 'backchannel', 'end', '8 seconds', 'backchannel then request', 'late backchannel then request', 'two phrases', 'manual', 'muted', 'disabled', 'send', 'short request', 'recorded preview padding', 'empty final after confirmed speech', 'negation then request', 'negation in first 200 ms', 'negation with cough', 'negation with echo', '480 ms reply', '480 ms protected head', '480 ms reply ends before preview', '480 ms pause', '480 ms stop sharing', 'recorded Hold'] as const)(
        'handles recorded microphone input over a Local reply (%s)', async (scenario) => {
            const bargeInEnabled = scenario !== 'disabled';
            const { context } = await prepareBrowserLocalVoice(scenario !== 'manual', false, true, bargeInEnabled);
            const { projectLocalVoiceSurfaceCapabilities } = await import('@/voice/registry/voiceProviderSurfaceCapabilities');
            const capabilities = projectLocalVoiceSurfaceCapabilities('local_conversation', (await getStorage()).getState().settings);
            expect(capabilities).not.toBeNull();
            expect(capabilities?.hearsWhileSpeaking).toBe(bargeInEnabled ? undefined : false);
            const engine = await loadLocalVoiceEngineWithCompatState();
            const startsWithRecorder = scenario === 'disabled' || scenario === 'manual' || scenario === 'recorded Hold';
            const restoreRecorder = startsWithRecorder ? await installRecordedBrowserMicrophone() : undefined;
            let turn: Promise<void> | undefined;
            try {
                const transcriptions: string[] = [];
                let uploadedPreview: Buffer | undefined;
                const emptyFinal = scenario === 'empty final after confirmed speech';
                const shortInput = scenario === '480 ms pause' ? 'Pause' : scenario === '480 ms stop sharing' ? 'Stop sharing' : 'No';
                const prefixScenario = scenario.startsWith('negation ');
                const startsInEchoGuard = scenario === 'negation in first 200 ms';
                const interruptionInGap = scenario === 'negation with cough' || scenario === 'negation with echo';
                let chunks: Uint8Array[] = [];
                let failManualSend = scenario === 'manual';
                const delayedBackchannel = createDeferred<void>();
                const fallback = machineRpcWithServerScope.getMockImplementation();
                machineRpcWithServerScope.mockImplementation(async request => {
                    switch (request.method) {
                        case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT:
                            chunks = [];
                            return { success: true, uploadId: 'utterance', chunkSizeBytes: 64 * 1024 };
                        case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK:
                            chunks.push(decodeBase64(DaemonVoiceInferenceSttUploadChunkRequestSchema.parse(request.payload)
                                .contentBase64, 'base64'));
                            return { success: true };
                        case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE:
                            return { success: true, uploadId: 'utterance', path: '/tmp/utterance',
                                sizeBytes: chunks.reduce((bytes, chunk) => bytes + chunk.byteLength, 0), sha256: 'utterance' };
                        case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE: {
                            const input = DaemonVoiceInferenceSttTranscribeRequestSchema.parse(request.payload);
                            expect(input.packId).toBe('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
                            if (startsWithRecorder && !vad.options) {
                                if (failManualSend) {
                                    failManualSend = false;
                                    return { ok: false, requestId: input.requestId, errorCode: 'model_not_installed', error: 'model not installed' };
                                }
                                return { ok: true, requestId: input.requestId, language: 'en', modelPackId: input.packId,
                                    text: 'What is the forecast?' };
                            }
                            const wav = Buffer.concat(chunks);
                            if (scenario === 'recorded preview padding') {
                                uploadedPreview = wav;
                                return { ok: true, requestId: input.requestId, language: 'en', modelPackId: input.packId, text: '' };
                            }
                            const pcm = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
                            const received = pcm.getInt16(44, true) === 8192 && pcm.getInt16(46, true) === 16384
                                ? 'The first words reach the next turn.' : 'The first words are missing.';
                            const samples = new Set<number>();
                            for (let offset = 44; offset < wav.length; offset += 2) {
                                samples.add(pcm.getInt16(offset, true));
                            }
                            const text = emptyFinal ? (transcriptions.length ? '' : 'Open my settings page.')
                                : scenario === 'echo' ? REPLY : scenario === 'backchannel' ? 'mhm' : scenario === 'cough' ? '' : scenario === 'short request' ? 'Open my settings page.'
                                : prefixScenario ? samples.has(24575)
                                    ? samples.has(8192) ? 'Do not send it' : 'send it'
                                    : samples.has(8192) ? 'Do not' : scenario === 'negation with echo' ? REPLY : ''
                                : scenario.startsWith('480 ms') ? shortInput
                                : scenario === 'backchannel then request' || scenario === 'late backchannel then request'
                                    ? samples.has(24575) && !samples.has(8192) ? 'Please make it warmer today.' : 'mhm'
                                    : scenario === 'two phrases' || scenario === 'manual'
                                        ? samples.has(8192)
                                            ? samples.has(24575) ? 'No, wait, add the rest of the sentence.' : 'No, wait'
                                            : 'The first words are missing.'
                                        : received;
                            transcriptions.push(text);
                            if (scenario === 'late backchannel then request' && text === 'mhm') {
                                await delayedBackchannel.promise;
                            }
                            return { ok: true, requestId: input.requestId, language: 'en', modelPackId: input.packId, text };
                        }
                        default:
                            return fallback?.(request);
                    }
                });

                const initialMute = scenario === 'muted' || scenario === 'recorded Hold';
                await engine.toggleLocalVoiceTurn('s1', undefined, undefined, undefined, undefined, undefined, initialMute);
                if (scenario === 'recorded Hold') {
                    const hold = engine.beginLocalVoiceHold('s1');
                    expect(await hold?.ready).toBe(true);
                    expect(vad.options).toBeUndefined();
                    expect(machineRpcWithServerScope.mock.calls.some(([request]) =>
                        request.method === RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT)).toBe(false);
                    const release = hold!.release();
                    await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledOnce());
                    await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('speaking'));
                    context.sources.find(item => item.start.mock.calls[0]?.length === 2)?.onended?.();
                    await release;
                    const uploads = machineRpcWithServerScope.mock.calls
                        .map(([request]) => request)
                        .filter(request => request.method === RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK);
                    expect(uploads.map(request => DaemonVoiceInferenceSttUploadChunkRequestSchema.parse(request.payload)
                        .contentBase64)).toEqual(['AQID']);
                    return;
                }
                if (scenario === 'manual') {
                    expect(vad.options).toBeUndefined();
                    await engine.commitLocalVoiceInput('s1');
                    expect(engine.getLocalVoiceState()).toMatchObject({ status: 'idle', error: 'stt_model_not_installed' });
                    expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
                    await engine.toggleLocalVoiceTurn('s1');
                    expect(engine.getLocalVoiceState()).toMatchObject({ status: 'recording', error: null });
                    expect(vad.options).toBeUndefined();
                }
                if (startsInEchoGuard) vi.spyOn(Date, 'now').mockReturnValue(Date.now());
                if (scenario === 'send') {
                    const clock = vi.spyOn(Date, 'now');
                    const now = Date.now();
                    vad.options?.onSpeechStart?.();
                    clock.mockReturnValue(now + 2_000);
                    vad.pendingSpeech = Float32Array.of(0.25, 0.5);
                    await engine.commitLocalVoiceInput('s1');
                    clock.mockRestore();
                } else {
                    turn = startsWithRecorder
                        ? engine.commitLocalVoiceInput('s1')
                        : engine.sendLocalVoiceAgentTextTurn('s1', 'What is the forecast?');
                }
                await vi.waitFor(() => expect(engine.getLocalVoiceState().status).toBe('speaking'));
                const source = context.sources.find(item => item.start.mock.calls[0]?.length === 2)!;
                if (scenario === 'send') {
                    expect(transcriptions).toEqual(['The first words reach the next turn.']);
                    expect(browser!.micTracks).toHaveLength(1);
                    source.onended?.();
                    return;
                }
                const muted = scenario === 'muted';
                if (muted || scenario === 'disabled') {
                    expect(vad.options).toBeUndefined();
                    expect(browser!.micTracks.filter(track => track.readyState === 'live')).toHaveLength(0);
                    source.onended?.();
                    await turn;
                    return;
                }
                expect(vad.options?.onSpeechStart, 'the recording detector still hears while the reply plays').toBeTypeOf('function');
                expect(vad.stream).toBe(browser!.micStream);
                expect(browser!.micTracks.filter(track => track.readyState === 'live')).toHaveLength(1);
                const now = Date.now();
                const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
                context.currentTime = 1;
                if (scenario !== 'end') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
                if (prefixScenario || scenario.startsWith('480 ms')) {
                    const onset = startsInEchoGuard ? 32 : scenario === '480 ms protected head' || scenario === '480 ms reply ends before preview' ? 320 : 1000;
                    const requestStarts = interruptionInGap ? 2_876 : 1_980;
                    for (let elapsed = 32; elapsed <= Math.max(8_100, requestStarts + 960 + 5_064); elapsed += 32) {
                        clock.mockReturnValue(now + onset + elapsed);
                        context.currentTime = (onset + elapsed) / 1000;
                        await vi.advanceTimersByTimeAsync(32);
                        const sample = elapsed <= 480 ? 0.25
                            : interruptionInGap && elapsed > 1_184 && elapsed <= 1_376 ? 0.5
                            : prefixScenario && elapsed > requestStarts && elapsed <= requestStarts + 960 ? 0.75 : 0;
                        await vad.hear!(sample ? 1 : 0, new Float32Array(512).fill(sample));
                        await new Promise<void>(resolve => setImmediate(resolve));
                        if (onset + elapsed < 800) expect(source.stop).not.toHaveBeenCalled();
                        if (elapsed === 1_600 && scenario === '480 ms reply') {
                            expect(transcriptions).toEqual(['No']);
                            const resumed = context.sources.at(-1);
                            expect(resumed).not.toBe(source);
                            expect(resumed?.start.mock.calls[0]?.[1]).toBeGreaterThan(0);
                            expect(engine.getLocalVoiceState().error).toBeNull();
                        }
                        if (scenario === '480 ms reply ends before preview' && elapsed === 512) {
                            expect(source.stop).not.toHaveBeenCalled();
                            source.onended?.();
                            await turn;
                        }
                    }
                    vi.useRealTimers();
                    if (interruptionInGap) {
                        expect(transcriptions.slice(0, 3)).toEqual([
                            'Do not', scenario === 'negation with echo' ? REPLY : '', 'send it',
                        ]);
                    }
                    if (scenario === '480 ms stop sharing') {
                        expect(transcriptions).toEqual(['Stop sharing', 'Stop sharing']);
                        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    } else {
                        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
                        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
                            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                                content: { type: 'text', text: prefixScenario ? 'Do not send it' : shortInput },
                            }) } }),
                        }));
                    }
                    return;
                }
                if (scenario === 'recorded preview padding') {
                    const frameMs = 32;
                    const frameSamples = 512;
                    const { getDefaultRealTimeVADOptions } = await import('@ricky0123/vad-web');
                    const paddingFrames = Math.floor(getDefaultRealTimeVADOptions('v5').preSpeechPadMs / frameMs);
                    const quietFrames = paddingFrames + 3;
                    for (let frame = 0; frame < quietFrames + 15 + 22; frame++) {
                        const elapsed = (frame + 1) * frameMs;
                        clock.mockReturnValue(now + 1000 + elapsed);
                        context.currentTime = (1000 + elapsed) / 1000;
                        await vi.advanceTimersByTimeAsync(frameMs);
                        const speech = frame >= quietFrames && frame < quietFrames + 15;
                        const sample = speech ? 0.75 : frame === 3 ? 0.5 : frame < quietFrames ? 0.125 : 0;
                        await vad.hear!(speech ? 1 : 0, new Float32Array(frameSamples).fill(sample));
                    }
                    await new Promise<void>(resolve => setImmediate(resolve));
                    expect(uploadedPreview).toBeDefined();
                    const sampleAtFrame = (frame: number) => uploadedPreview!.readInt16LE(44 + frame * frameSamples * 2);
                    expect([sampleAtFrame(0), sampleAtFrame(1), sampleAtFrame(paddingFrames)]).toEqual([16384, 4096, 24575]);
                    return;
                }
                if (scenario === 'short request' || emptyFinal) {
                    for (let elapsed = 32; elapsed <= 6_016; elapsed += 32) {
                        clock.mockReturnValue(now + 1000 + elapsed);
                        context.currentTime = (1000 + elapsed) / 1000;
                        await vi.advanceTimersByTimeAsync(32);
                        const speaks = elapsed <= 800;
                        await vad.hear!(speaks ? 1 : 0, new Float32Array(512).fill(speaks ? 0.25 : 0));
                        await new Promise<void>(resolve => setImmediate(resolve));
                    }
                    expect(transcriptions[0]).toBe('Open my settings page.');
                    expect(context.sources.at(-1), 'the recognised words stop the reply').toBe(source);
                    vi.useRealTimers();
                    if (emptyFinal) {
                        await vi.waitFor(() => expect(engine.getLocalVoiceState()).toMatchObject({
                            status: 'recording', error: 'empty_transcript',
                        }));
                        expect(transcriptions).toEqual(['Open my settings page.', '']);
                        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                        return;
                    }
                    await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
                    expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
                        body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                            content: { type: 'text', text: 'Open my settings page.' },
                        }) } }),
                    }));
                    return;
                }
                vad.options?.onSpeechStart?.();
                expect(source.stop).toHaveBeenCalledOnce();
                if (scenario === 'end') {
                    await engine.stopLocalVoiceSession();
                    expect(browser!.micTrack.readyState).toBe('ended');
                    expect(machineRpcWithServerScope.mock.calls.some(([request]) =>
                        request.method === RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT)).toBe(false);
                    expect(transcriptions).toEqual([]);
                    expect(fileDelete).not.toHaveBeenCalled();
                    return;
                }
                let elapsed = 0;
                const audio: number[] = [];
                const frames = async (ms: number, strength: number, sample: number) => {
                    const end = elapsed + ms;
                    const count = Math.ceil(ms / 32);
                    for (let i = 0; i < count; i++) {
                        const next = Math.min(end, elapsed + 32);
                        clock.mockReturnValue(now + 1000 + next);
                        context.currentTime = (1000 + next) / 1000;
                        await vi.advanceTimersByTimeAsync(next - elapsed);
                        elapsed = next;
                        const frame = new Float32Array(512).fill(sample);
                        vad.options?.onFrameProcessed?.({ isSpeech: strength, notSpeech: 1 - strength }, frame);
                        audio.push(...frame);
                    }
                };
                if (scenario === '8 seconds') {
                    const pausedSource = context.sources.at(-1);
                    for (let block = 0; block < 8; block++) {
                        await frames(1000, 1, 0.25);
                        expect(context.sources.at(-1), `Parakeet reply restarted by ${elapsed} ms`).toBe(pausedSource);
                    }
                    expect(transcriptions).toEqual([]);
                    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    return;
                }
                if (scenario === 'two phrases' || scenario === 'manual') {
                    expect(vad.options?.redemptionMs).toBe(scenario === 'manual' ? Infinity : 5_000);
                    await frames(960, 1, 0.25);
                    await frames(704, 0, 0);
                    await new Promise<void>(resolve => setImmediate(resolve));
                    expect(transcriptions).toEqual(['No, wait']);
                    await turn;
                    expect(context.sources.at(-1)).toBe(source);
                    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    await frames(796, 0, 0);
                    await frames(960, 1, 0.75);
                    await frames(4_999, 0, 0);
                    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    expect(transcriptions).toEqual(['No, wait']);
                    if (scenario === 'manual') {
                        vad.pendingSpeech = Float32Array.from(audio);
                        await engine.commitLocalVoiceInput('s1');
                    } else {
                        await vi.advanceTimersByTimeAsync(1);
                        clock.mockReturnValue(now + 1000 + elapsed + 1);
                        vad.options?.onSpeechEnd?.(Float32Array.from(audio));
                    }
                    await vi.waitFor(() => expect(transcriptions).toEqual(['No, wait', 'No, wait, add the rest of the sentence.']));
                    await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
                    expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
                        body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                            content: { type: 'text', text: 'No, wait, add the rest of the sentence.' },
                        }) } }),
                    }));
                    return;
                }
                if (scenario === 'backchannel then request' || scenario === 'late backchannel then request') {
                    await frames(192, 1, 0.25);
                    await frames(704, 0, 0);
                    await new Promise<void>(resolve => setImmediate(resolve));
                    const priorSource = context.sources.at(-1)!;
                    if (scenario === 'late backchannel then request') {
                        expect(priorSource).toBe(source);
                        await frames(192, 1, 0.75);
                        delayedBackchannel.resolve();
                        await new Promise<void>(resolve => setImmediate(resolve));
                        expect(context.sources.at(-1), 'the earlier backchannel resumed playback over the next phrase').toBe(priorSource);
                        await frames(768, 1, 0.75);
                    } else {
                        expect(priorSource).not.toBe(source);
                        await frames(960, 1, 0.75);
                    }
                    await frames(704, 0, 0);
                    await turn;
                    expect(context.sources.at(-1)).toBe(priorSource);
                    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    await frames(4_296, 0, 0);
                    vad.options?.onSpeechEnd?.(Float32Array.from(audio));
                    await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
                    expect(transcriptions).toEqual(['mhm', 'Please make it warmer today.', 'Please make it warmer today.']);
                    expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
                        body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                            content: { type: 'text', text: 'Please make it warmer today.' },
                        }) } }),
                    }));
                    return;
                }
                if (scenario === 'cough' || scenario === 'backchannel' || scenario === 'echo') {
                    await frames(192, 1, 0.25);
                    await frames(672, 0, 0);
                    expect(context.sources.at(-1)).toBe(source);
                    await frames(32, 0, 0);
                    await new Promise<void>(resolve => setImmediate(resolve));
                    expect(elapsed).toBe(896);
                    const resumed = context.sources.at(-1);
                    expect(resumed).not.toBe(source);
                    resumed?.onended?.();
                    await turn;
                    expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
                    expect(engine.getLocalVoiceState().error).toBeNull();
                    expect(transcriptions).toEqual([scenario === 'cough' ? '' : scenario === 'echo' ? REPLY : 'mhm']);
                    return;
                }
                clock.mockReturnValue(now + 3000);
                vad.options?.onSpeechEnd?.(Float32Array.of(0.25, 0.5));
                await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
                expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
                    body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                        role: 'user', content: { type: 'text', text: 'The first words reach the next turn.' },
                    }) } }),
                }));
                expect(transcriptions).toEqual(['The first words reach the next turn.']);
                expect(browser!.micTracks).toHaveLength(1);
            } finally {
                await engine.stopLocalVoiceSession();
                await turn;
                restoreRecorder?.();
            }
        }, 15_000,
    );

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

    it('keeps both streaming segments until the configured acoustic endpoint', async () => {
        const reply = await startReply();
        const speechFrame = new Float32Array(512).fill(0.25);
        await reply.setTime(1_000);
        vad.options?.onSpeechStart?.();
        vad.options?.onFrameProcessed?.({ isSpeech: 1, notSpeech: 0 }, speechFrame);
        await reply.setTime(1_960);
        await reply.frame(seq => ({ type: 'partial', seq, text: 'No, wait', isEndpoint: false, confidence: null }));
        await reply.turn;
        await reply.setTime(2_660);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'No, wait', reason: 'vad' }));
        expect(reply.finishedAt).toEqual([]);
        await reply.setTime(3_460);
        vad.options?.onFrameProcessed?.({ isSpeech: 1, notSpeech: 0 }, speechFrame);
        await reply.setTime(4_420);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: 'add the rest of the sentence.', reason: 'vad' }));
        await reply.setTime(9_419);
        expect(reply.finishedAt).toEqual([]);
        expect(reply.context.sources.at(-1)).toBe(reply.source);
        expect(localVoicePendingEnqueue).toHaveBeenCalledOnce();
        await reply.setTime(9_420);
        vad.options?.onSpeechEnd?.(speechFrame);
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2));
        expect(reply.finishedAt.map(at => at - reply.now)).toEqual([9_420]);
        expect(localVoicePendingEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                content: { type: 'text', text: 'No, wait add the rest of the sentence.' },
            }) } }),
        }));
    }, 60_000);

    it('keeps the reply stopped for the default silence before the daemon endpoint', async () => {
        const reply = await startReply();
        await reply.setTime(1000);
        vad.options?.onSpeechStart?.();
        await reply.setTime(3100);
        await reply.frame(seq => ({ type: 'partial', seq, text: PARTIAL, isEndpoint: false, confidence: null }));
        expect(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs).toBe(5_000);
        await reply.setTime(8100);
        expect(reply.context.sources.at(-1), 'streaming reply restarted during the default 5 s silence').toBe(reply.source);
        vad.options?.onSpeechEnd?.(new Float32Array(0));
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reply.finishedAt).toEqual([]);
        await reply.frame(seq => ({ type: 'endpoint', seq, transcript: FINAL, reason: 'vad' }));
        await reply.turn;
        await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(2), { interval: 1 });
        expect(reply.finishedAt.map(time => time - reply.now)).toEqual([8100]);
    }, 60_000);
});
