import { Platform } from 'react-native';
import { isHostedVoiceStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import { createOpenAiRealtimeWebSocketDriver, type VoiceHostedConversationService, type VoiceRealtimeJsonValue } from '@happier-dev/plugin-sdk/voice/client';
import { createDaemonSpeechPcmCapture } from '@/voice/runtime/daemonInference/DaemonSpeechPcmCapture';
import { encodePcm16LeBytesBase64 } from '@/voice/runtime/connection/Pcm16LeBase64';
import { createLiveMicSession } from '@/voice/runtime/mic/createLiveMicSession';
import { classifyVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { classifyHostedVoiceHandshakeError, recordVoiceRuntimeFailure } from '@/voice/runtime/voiceRuntimeFailureCode';
import {
    readServerUnreachableFetchCode,
    SERVER_UNREACHABLE_ERROR_CODE,
} from '@/sync/runtime/connectivity/transientConnectivityErrors';

import type { DictationCaptureOwner, VoiceDictationCaptureError } from './VoiceDictationController';

const sampleRate = 24_000;

function failure(code: string): Error {
    return Object.assign(new Error(code), { code });
}

function record(value: unknown): Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>> : {};
}

export function createHostedDictationCapture(deps: Readonly<{
    onWithdraw(sessionId: string): Promise<void>;
    onError(error: VoiceDictationCaptureError): void;
    onPartialTranscript(partial: { controlSessionId: string; transcript: string }): void;
    maxRecordingBytes: number;
}>) {
    let active: ReturnType<typeof createAttempt> | null = null;
    let retainedRecording: Readonly<{ sessionId: string; chunks: readonly Uint8Array[]; bytes: number }> | null = null;

    function createAttempt(args: Parameters<DictationCaptureOwner['startCapture']>[0]) {
        const { sessionId } = args;
        const replay = retainedRecording?.sessionId === sessionId ? retainedRecording : null;
        const controller = new AbortController();
        const signal = controller.signal;
        const abort = () => controller.abort(args.signal?.reason);
        if (args.signal?.aborted) abort();
        else args.signal?.addEventListener('abort', abort, { once: true });

        let hosted: VoiceHostedConversationService | null = null;
        const mic = createLiveMicSession();
        let driver: ReturnType<typeof createOpenAiRealtimeWebSocketDriver> | null = null;
        let providerConversationId: string | null = null;
        let expires: ReturnType<typeof setTimeout> | null = null;
        let receivedAudio = false;
        let commitRequested = false;
        let partial = '';
        let stopped: Promise<void> | null = null;
        let finalSettled = false;
        let interruptionReason: string | null = null;
        let recordingBytes = replay?.bytes ?? 0;
        let recordingTooLarge = false;
        const recordingChunks: Uint8Array[] = replay ? [...replay.chunks] : [];
        let settleFinal: (result: { text: string | null } | { error: Error }) => void;
        const final = new Promise<{ text: string | null } | { error: Error }>(resolve => { settleFinal = resolve; });
        const reportFailure = (error: unknown) => {
            const recordingKept = recordingChunks.length > 0;
            if (recordingKept) {
                // The controller can stop capture as soon as it hears about the failure.
                retainedRecording = { sessionId, chunks: recordingChunks, bytes: recordingBytes };
            }
            const typed = classifyVoiceMachineError(error);
            deps.onError({
                controlSessionId: sessionId,
                kind: typed.kind,
                reason: readServerUnreachableFetchCode(error) ?? typed.reason,
                recordingKept,
            });
        };
        const settle = (result: { text: string | null } | { error: Error }) => {
            if (finalSettled) return;
            finalSettled = true;
            settleFinal(result);
        };
        const fail = (error: Error) => {
            if (finalSettled || signal.aborted) return;
            settle({ error });
            reportFailure(error);
        };
        const markInterrupted = (reason: string = SERVER_UNREACHABLE_ERROR_CODE): void => {
            if (interruptionReason !== null || signal.aborted) return;
            interruptionReason = recordingTooLarge ? 'recorded_audio_limit_exceeded' : reason;
            if (replay || commitRequested || recordingTooLarge) fail(failure(interruptionReason));
        };
        const pcm = createDaemonSpeechPcmCapture({
            micSession: mic,
            capturePurpose: 'dictation',
            sampleRate,
            signal,
            onAudioStarted: () => {},
            async onChunk(bytes) {
                if (signal.aborted) return;
                if (!replay && !recordingTooLarge) {
                    const nextBytes = recordingBytes + bytes.byteLength;
                    if (nextBytes > deps.maxRecordingBytes) {
                        recordingTooLarge = true;
                        recordingChunks.length = 0;
                        if (interruptionReason !== null) fail(failure('recorded_audio_limit_exceeded'));
                    } else {
                        recordingChunks.push(bytes.slice());
                        recordingBytes = nextBytes;
                    }
                }
                receivedAudio = true;
                if (!driver || interruptionReason !== null) return;
                try {
                    driver.sendAudioChunk(encodePcm16LeBytesBase64(bytes));
                } catch {
                    markInterrupted();
                }
            },
            onError: error => {
                markInterrupted(error.reason);
                fail(failure(interruptionReason ?? error.reason));
            },
        });
        function stop(): Promise<void> {
            if (stopped) return stopped;
            args.signal?.removeEventListener('abort', abort);
            signal.removeEventListener('abort', onAbort);
            controller.abort();
            if (expires !== null) clearTimeout(expires);
            settle({ text: null });
            stopped = (async () => {
                const outcomes = await Promise.allSettled([
                    pcm.stop(),
                    mic.teardown(),
                    driver?.close({ code: 'user_stop' }),
                ]);
                outcomes.push(...await Promise.allSettled([
                    providerConversationId
                        ? hosted?.complete({ providerConversationId })
                        : hosted?.abort(),
                ]));
                for (const outcome of outcomes) {
                    if (outcome.status === 'rejected') {
                        recordVoiceRuntimeFailure('hosted_dictation', 'provider_error', 'provider_error', 'hosted_dictation_cleanup_failed');
                    }
                }
            })();
            return stopped;
        }
        const onAbort = () => { void stop(); };
        signal.addEventListener('abort', onAbort, { once: true });

        function* replayEvents(): Iterable<VoiceRealtimeJsonValue> {
            for (const bytes of recordingChunks) {
                yield { type: 'input_audio_buffer.append', audio: encodePcm16LeBytesBase64(bytes) };
            }
            commitRequested = true;
            yield { type: 'input_audio_buffer.commit' };
        }

        return {
            sessionId,
            async start() {
                try {
                    if (!replay) await mic.ensureActive();
                    const { createBundledHostedConversationService } = await import('@/voice/registry/bundledConversationRuntimeHost');
                    if (signal.aborted) return;
                    hosted = createBundledHostedConversationService({
                        purpose: 'dictation',
                        signal,
                        isCurrent: () => !signal.aborted,
                        onWithdraw: () => deps.onWithdraw(sessionId),
                    });
                    const admission = await hosted.start({ sessionId: args.transcriptionSessionId ?? null });
                    if (!admission.allowed) throw failure(admission.reason);
                    if (!admission.endpointUrl) {
                        throw failure('provider_response_invalid');
                    }
                    const remainingMs = admission.expiresAtMs - Date.now();
                    const deadlineCause = admission.deadlineCause ?? 'voice_lease_expired';
                    if (remainingMs <= 0) throw failure(deadlineCause);
                    expires = setTimeout(() => fail(failure(deadlineCause)), remainingMs);
                    const endpoint = new URL(admission.endpointUrl);
                    if ((endpoint.protocol !== 'wss:' && endpoint.protocol !== 'ws:') || endpoint.username || endpoint.password || endpoint.hash) {
                        throw failure('provider_response_invalid');
                    }
                    const platform = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web';
                    const language: unknown = args.settings?.voice?.dictation?.language;
                    driver = createOpenAiRealtimeWebSocketDriver({
                        endpoint: endpoint.href, platform, model: null, conversationId: null,
                        auth: platform === 'web'
                            ? { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: `openai-insecure-api-key.${admission.token}` }
                            : { kind: 'bearer_token', placement: 'authorization_header', value: admission.token },
                        diagnosticPrefix: 'hosted_dictation',
                        subprotocols: ['realtime'],
                        sessionUpdate: {
                            type: 'session.update',
                            session: {
                                type: 'transcription',
                                ...(typeof language === 'string' ? { audio: { input: { transcription: { language } } } } : {}),
                            },
                        },
                        onConversationId: id => { providerConversationId = id; },
                    });
                    await driver.open({
                        signal,
                        onTransport(event) {
                            if (event.type === 'session_identity') providerConversationId ??= event.sessionId;
                        },
                        onControl(value) {
                            const event = record(value);
                            if (signal.aborted || finalSettled) return;
                            switch (event.type) {
                                case 'conversation.item.input_audio_transcription.delta':
                                    if (typeof event.delta === 'string') {
                                        partial += event.delta;
                                        deps.onPartialTranscript({ controlSessionId: sessionId, transcript: partial });
                                    }
                                    break;
                                case 'conversation.item.input_audio_transcription.completed':
                                    if (commitRequested && typeof event.transcript === 'string') settle({ text: event.transcript });
                                    break;
                                case 'conversation.item.input_audio_transcription.failed':
                                case 'error': {
                                    const code = record(event.error).code;
                                    if (commitRequested && code === 'input_audio_buffer_commit_empty') settle({ text: null });
                                    else if (commitRequested && code === 'voice_stt_failed') markInterrupted('transcription_failed');
                                    else fail(failure(code === 'stt_language_unavailable' || isHostedVoiceStopCause(code) ? code : 'transcription_failed'));
                                    break;
                                }
                            }
                        },
                        onRemoteClose: reason => {
                            if (isHostedVoiceStopCause(reason)) fail(failure(reason));
                            else markInterrupted();
                        },
                    }).catch(error => { throw classifyHostedVoiceHandshakeError(error); });
                    if (!replay) await pcm.start();
                } catch (error) {
                    if (!signal.aborted) reportFailure(error);
                    await stop();
                    throw error;
                }
            },
            async finish() {
                if (signal.aborted) return null;
                if (!replay) {
                    try {
                        await pcm.finish();
                    } catch (error) {
                        if (signal.aborted) return null;
                        markInterrupted(classifyVoiceMachineError(error).reason);
                    }
                }
                if (interruptionReason !== null) {
                    fail(failure(interruptionReason));
                }
                if ((receivedAudio || (replay && recordingChunks.length > 0))
                    && driver && !signal.aborted && !finalSettled && interruptionReason === null) {
                    try {
                        if (replay) {
                            await driver.sendBufferedEvents(replayEvents(), signal);
                        } else {
                            commitRequested = true;
                            await driver.sendControl({ type: 'input_audio_buffer.commit' });
                        }
                    } catch {
                        markInterrupted();
                    }
                } else {
                    if (!finalSettled) settle({ text: null });
                }
                const outcome = await final;
                if ('error' in outcome) {
                    if (interruptionReason !== null) return null;
                    throw outcome.error;
                }
                if (outcome.text !== null) retainedRecording = null;
                return outcome.text;
            },
            stop,
        };
    }

    return {
        async startCapture(args: Parameters<DictationCaptureOwner['startCapture']>[0]) {
            const attempt = createAttempt(args);
            active = attempt;
            try {
                await attempt.start();
            } catch (error) {
                if (active === attempt) active = null;
                throw error;
            }
        },
        async stopCapture(sessionId: string) {
            return active?.sessionId === sessionId ? await active.finish() : null;
        },
        async stopSession(sessionId?: string | null, options?: Readonly<{ preserveRecording?: boolean }>) {
            const attempt = active;
            if (!attempt || (sessionId && attempt.sessionId !== sessionId)) {
                if (!options?.preserveRecording && (!sessionId || retainedRecording?.sessionId === sessionId)) {
                    retainedRecording = null;
                }
                return;
            }
            active = null;
            await attempt.stop();
            if (!options?.preserveRecording) retainedRecording = null;
        },
    };
}
