import { readLocalConversationVoiceSettings, readLocalDirectVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { assertMachineNotReportedOfflineV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { DaemonVoiceSpeechTranscribeRequestSchema, DaemonVoiceSpeechTranscribeResponseSchema } from '@happier-dev/protocol/daemon/voiceSpeech';
import { DaemonVoiceInferenceSttTranscribeRequestSchema, DaemonVoiceInferenceSttUploadChunkRequestSchema, DaemonVoiceInferenceSttUploadInitRequestSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { createDeferred } from '@/dev/testkit';
import { createElement } from 'react';
import { renderScreen } from '@/dev/testkit';
import { usePrivateEntry } from '@/components/ui/forms/privateEntry';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { ScopedRpcSocketConnectionTimeoutError } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';

import {
    getStorage,
    fileDelete,
    loadLocalVoiceEngineWithCompatState,
    machineRpcWithServerScope,
    emitSpeechRecEvent,
    speechRecStop,
    speechRecStart,
    localVoicePendingEnqueue,
    localVoiceSpeechTranscription,
    localVoiceSpeechOutputBoundary,
    registerLocalVoiceEngineHarnessHooks,
    readLocalVoiceMachinePrerequisites,
    setRecorderUri,
    setNextRecorderPrepareError,
} from './localVoiceEngine.testHarness';

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('local voice engine recording lifecycle', () => {
    registerLocalVoiceEngineHarnessHooks();

    async function readRecordedFailureCopy() {
        const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
        const { resolveVoiceMachineErrorTranslationKey } = await import('@/voice/runtime/machine/voiceMachineErrorCopy');
        const failure = getVoiceConversationRuntimeSnapshot().error;
        if (!failure) throw new Error('Expected the recorded turn to expose a recovery reason');
        return resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason);
    }

    it('suspends a recording for private entry and restores the existing microphone choice', async () => {
        const { toggleLocalVoiceTurn, setLocalVoiceMuted } = await loadLocalVoiceEngineWithCompatState();
        const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
        function PrivateEntry() {
            usePrivateEntry(true);
            return null;
        }
        await toggleLocalVoiceTurn('private-recording');
        const recorder = localVoiceSpeechOutputBoundary.fileRecording;
        const entry = await renderScreen(createElement(PrivateEntry));
        try {
            expect(recorder.setMuted).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
            expect(getVoiceConversationRuntimeSnapshot().micMuted).toBe(false);
            await setLocalVoiceMuted('private-recording', true);
        } finally {
            await entry.unmount();
        }
        expect(recorder.setMuted).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
        await setLocalVoiceMuted('private-recording', false);
        expect(recorder.setMuted).toHaveBeenLastCalledWith(expect.objectContaining({ muted: false }));
    });

    it.each([
        ['HE BEGAN A CONFUSED COMPLAINT AGAINST THE WIZARD.', 'He began a confused complaint against the wizard.'],
        ['Open README.md for API', 'Open README.md for API'],
    ])('persists normalized recorded speech: %s', async (transcript, expected) => {
        localVoiceSpeechTranscription.mockResolvedValueOnce(transcript);
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await toggleLocalVoiceTurn('s1');
        expect(localVoicePendingEnqueue).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: expected },
            }) } }),
        }));
    });

    it('sends what a person said with the speech model on the computer that hears a whole utterance at once', async () => {
        const packId = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalDirectVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            providerId: 'local_direct', executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...voice.providers, local_direct: { schemaVersion: 1, config: { ...config,
                stt: { ...config.stt, provider: 'local_neural', localNeural: { assetId: packId, language: 'en', execution: 'daemon' } },
                tts: { ...config.tts, autoSpeakReplies: false },
                handsFree: { ...config.handsFree, enabled: true },
            } } } } } });
        const fallback = machineRpcWithServerScope.getMockImplementation();
        let uploadedBytes = 0;
        // The receiving computer: this pack answers a whole recording and refuses a live stream.
        machineRpcWithServerScope.mockImplementation(async (request: any) => {
            switch (request?.method) {
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START:
                    return { ok: false, errorCode: 'runtime_unavailable', error: 'runtime_unavailable' };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT:
                    DaemonVoiceInferenceSttUploadInitRequestSchema.parse(request.payload);
                    return { success: true, uploadId: 'utterance', chunkSizeBytes: 64 * 1024 };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK:
                    uploadedBytes += DaemonVoiceInferenceSttUploadChunkRequestSchema.parse(request.payload).contentBase64.length;
                    return { success: true };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE:
                    return { success: true, uploadId: 'utterance', path: '/tmp/utterance', sizeBytes: uploadedBytes, sha256: 'utterance' };
                case RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE: {
                    const input = DaemonVoiceInferenceSttTranscribeRequestSchema.parse(request.payload);
                    return { ok: true, requestId: input.requestId, language: 'en', modelPackId: input.packId,
                        text: input.packId === packId && uploadedBytes > 0 ? 'Check the forecast.' : '' };
                }
                default:
                    return await fallback!(request);
            }
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState()).toMatchObject({ status: 'recording', error: null });
        await toggleLocalVoiceTurn('s1');

        expect(localVoicePendingEnqueue).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1', body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                role: 'user', content: { type: 'text', text: 'Check the forecast.' },
            }) } }),
        }));
    });

    it('cleans up and reports an error when recording initialization fails', async () => {
        setNextRecorderPrepareError(new Error('prepare failed'));

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await expect(toggleLocalVoiceTurn('s1')).rejects.toThrow('prepare failed');
        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('recording_start_failed');
    });

    it('keeps the daemon-selected STT provider failure observable after recorded capture', async () => {
        const fallback = machineRpcWithServerScope.getMockImplementation();
        machineRpcWithServerScope.mockImplementation(async (request: any) => {
            if (request?.method === RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE) {
                const input = DaemonVoiceSpeechTranscribeRequestSchema.parse(request.payload);
                expect(input.target).toMatchObject({ pluginId: 'happier.voice.openai-compat', localId: 'stt' });
                return DaemonVoiceSpeechTranscribeResponseSchema.parse({ ok: false, errorCode: 'provider_unavailable' });
            }
            if (!fallback) throw new Error('missing local voice machine RPC fallback');
            return await fallback(request);
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(localVoiceSpeechTranscription).toHaveBeenCalledTimes(0);
        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('stt_provider_unavailable');
        expect(await readRecordedFailureCopy()).toBe('settingsProviders.errors.unreachableDescription');
    });

    it.each([
        ['daemon RPC transport', () => createRpcCallError({
            error: 'Socket disconnected', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
        }), 'settingsVoice.local.machineErrors.transport_disconnect'],
        ['Home transport', () => new ServerScopedTransportUnavailableError(), 'settingsPlugins.targetSelection.unreachableThisHome'],
        ['scoped Home connection', () => new ScopedRpcSocketConnectionTimeoutError('reachability-wait'), 'settingsPlugins.targetSelection.unreachableThisHome'],
    ] as const)('shows connection recovery when the browser loses %s', async (_transport, failure, copy) => {
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        machineRpcWithServerScope.mockRejectedValueOnce(failure());
        await toggleLocalVoiceTurn('s1');
        expect(await readRecordedFailureCopy()).toBe(copy);
    });

    it('shows Home recovery when the browser goes offline with a transcription RPC in flight', async () => {
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        vi.stubGlobal('navigator', { onLine: false });
        try {
            machineRpcWithServerScope.mockRejectedValueOnce(createRpcCallError({
                error: 'socket has been disconnected', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN,
            }));
            await toggleLocalVoiceTurn('s1');
            expect(await readRecordedFailureCopy()).toBe('settingsPlugins.targetSelection.unreachableThisHome');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('shows the existing machine recovery when the selected computer goes offline', async () => {
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        machineRpcWithServerScope.mockImplementationOnce(async () => {
            assertMachineNotReportedOfflineV1({ active: false, presenceProtocolVersion: 1 });
            throw new Error('Expected the Home presence verdict to refuse the RPC');
        });
        await toggleLocalVoiceTurn('s1');
        expect(await readRecordedFailureCopy()).toBe('settingsProviders.errors.machineOfflineTitle');
    });

    it.each([
        [RPC_ERROR_CODES.OUTCOME_UNKNOWN, 'machine_offline'],
        ['provider_unavailable', 'stt_provider_unavailable'],
    ] as const)('names the computer that went offline only after transcription failed with %s', async (errorCode, reason) => {
        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        machineRpcWithServerScope.mockRejectedValueOnce(createRpcCallError({ error: 'no answer', errorCode }));
        await toggleLocalVoiceTurn('s1');
        expect(getLocalVoiceState().error).not.toBe('machine_offline');
        const storage = await getStorage();
        storage.__setState({ machines: { ...storage.getState().machines,
            'machine-1': { ...storage.getState().machines['machine-1'], active: false, presenceProtocolVersion: 1 } } });
        expect(getLocalVoiceState().error).toBe(reason);
    });

    it.each([
        [RPC_ERROR_CODES.OUTCOME_UNKNOWN, 'before', 'server_unreachable'],
        [RPC_ERROR_CODES.OUTCOME_UNKNOWN, 'after', 'server_unreachable'],
        ['model_not_installed', 'after', 'stt_model_not_installed'],
    ] as const)('names the lost Home when transcription failed with %s and the connection was known lost %s it', async (errorCode, known, reason) => {
        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        const storage = await getStorage();
        await toggleLocalVoiceTurn('s1');
        machineRpcWithServerScope.mockImplementationOnce(async () => {
            if (known === 'before') storage.__setState({ endpointStatus: 'offline' });
            throw createRpcCallError({ error: 'no answer', errorCode });
        });
        try {
            await toggleLocalVoiceTurn('s1');
            if (known === 'after') {
                expect(getLocalVoiceState().error).not.toBe('server_unreachable');
                storage.__setState({ endpointStatus: 'offline' });
            }
            expect(getLocalVoiceState().error).toBe(reason);
            // The call has ended: a returning Home does not take its reason away.
            storage.__setState({ endpointStatus: 'online' });
            expect(getLocalVoiceState().error).toBe(reason);
        } finally {
            storage.__setState({ endpointStatus: 'online' });
        }
    });

    it('resets to idle when STT request throws (network error)', async () => {
        localVoiceSpeechTranscription.mockRejectedValueOnce(new Error('network down'));

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('stt_failed');
        expect(fileDelete).toHaveBeenCalledOnce();
    });

    it('surfaces a failed recorded-audio cleanup instead of silently treating the attempt as clean', async () => {
        fileDelete.mockImplementationOnce(() => { throw new Error('recording_delete_failed'); });
        localVoiceSpeechTranscription.mockResolvedValueOnce('');

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(fileDelete).toHaveBeenCalledOnce();
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            error: 'recording_cleanup_failed',
        });
    });

    it('keeps a recorded-audio cleanup failure visible when End Voice interrupts native finalization', async () => {
        const cleanupFailure = new Error('recording_delete_failed');
        const finalizationStarted = createDeferred<void>();
        const finalizedRecording = createDeferred<{ uri: string }>();
        localVoiceSpeechOutputBoundary.fileRecording.stop.mockImplementationOnce(() => {
            finalizationStarted.resolve();
            return finalizedRecording.promise;
        });
        fileDelete.mockImplementationOnce(() => { throw cleanupFailure; });

        const {
            getLocalVoiceState,
            stopLocalVoiceSession,
            toggleLocalVoiceTurn,
        } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        const stopAndTranscribe = toggleLocalVoiceTurn('s1');
        await finalizationStarted.promise;

        // The native owner joins recording retirement before publishing End.
        const ending = stopLocalVoiceSession();
        finalizedRecording.resolve({ uri: 'file:///tmp/rec.m4a' });
        await expect(ending).resolves.toBeUndefined();
        await expect(stopAndTranscribe).resolves.toBeUndefined();

        expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        expect(fileDelete).toHaveBeenCalledOnce();
        expect(getLocalVoiceState()).toMatchObject({
            status: 'idle',
            error: 'recording_cleanup_failed',
        });
    });

    it('puts recorded speech into the Session draft and ends the call when the person chose the composer', async () => {
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice, providers: { ...voice.providers,
            local_conversation: { schemaVersion: 1, config: {
                ...readLocalConversationVoiceSettings(voice), transcriptDelivery: 'composer' } } } } } });
        localVoiceSpeechTranscription.mockResolvedValueOnce('Check the forecast.');
        const { toggleLocalVoiceTurn } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await toggleLocalVoiceTurn('s1');
        const { getSessionComposerDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        expect(getSessionComposerDraftSnapshot(storage.getState().profileScope!, { kind: 'session', sessionId: 's1' })?.composer.text.value).toBe('Check the forecast.');
        const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
        expect(getVoiceConversationRuntimeSnapshot().state).toBe('disconnected');
        expect(fileDelete).toHaveBeenCalledOnce();
    });

    it('keeps recorded-audio transcription on the admitted STT settings after a mid-capture setting change', async () => {
        const storage = await getStorage();
        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        const beforeCapture = await readLocalVoiceMachinePrerequisites();
        await toggleLocalVoiceTurn('s1');

        storage.__setState({
            settings: {
                ...storage.getState().settings,
                voice: {
                    ...storage.getState().settings.voice,
                    providerId: 'local_direct',
                    providers: {
                        ...storage.getState().settings.voice.providers,
                        local_direct: {
                            ...storage.getState().settings.voice.providers.local_direct,
                            config: {
                                ...readLocalDirectVoiceSettings(storage.getState().settings.voice),
                                stt: {
                                    ...readLocalDirectVoiceSettings(storage.getState().settings.voice).stt,
                                    provider: 'device',
                                },
                            },
                        },
                    },
                },
            },
        });
        localVoiceSpeechTranscription.mockResolvedValueOnce('');
        speechRecStop.mockImplementation(() => {
            queueMicrotask(() => emitSpeechRecEvent('end', {}));
        });

        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(localVoiceSpeechTranscription, JSON.stringify({
            beforeCapture, afterCapture: await readLocalVoiceMachinePrerequisites(), state: getLocalVoiceState(),
        })).toHaveBeenCalledWith(expect.objectContaining({
            target: { pluginId: 'happier.voice.openai-compat', localId: 'stt' },
        }));
        expect(speechRecStart).not.toHaveBeenCalled();
        expect(fileDelete).toHaveBeenCalledOnce();
    });

    it('surfaces a missing finalized recording URI instead of silently completing an empty turn', async () => {
        setRecorderUri(null);

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');
        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(localVoiceSpeechTranscription).not.toHaveBeenCalled();
        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('recording_uri_missing');
    });

    it('maps a daemon STT request timeout to a recoverable idle failure', async () => {
        const fallback = machineRpcWithServerScope.getMockImplementation();
        machineRpcWithServerScope.mockImplementation(async (request: any) => {
            if (request?.method === RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE) {
                return {
                    ok: false,
                    errorCode: 'request_timeout',
                };
            }
            if (!fallback) throw new Error('missing local voice machine RPC fallback');
            return await fallback(request);
        });

        const { toggleLocalVoiceTurn, getLocalVoiceState } = await loadLocalVoiceEngineWithCompatState();
        await toggleLocalVoiceTurn('s1');

        await expect(toggleLocalVoiceTurn('s1')).resolves.toBeUndefined();

        expect(getLocalVoiceState().status).toBe('idle');
        expect(getLocalVoiceState().error).toBe('stt_request_timeout');
    });


});
