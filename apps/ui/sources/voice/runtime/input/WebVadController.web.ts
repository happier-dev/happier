import { VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT } from '@happier-dev/protocol/voice/runtimeConfig';
import { VOICE_RUNTIME_CONFIG_DEFAULTS } from '@/voice/runtime/voiceRuntimeConfigDefaults';
import type { MicSession } from '@/voice/runtime/mic/MicSession';
import { recordVoiceRuntimeFailure } from '@/voice/runtime/voiceRuntimeFailureCode';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';

import type { RecordedSpeechPreviewDisposition, TurnEndpointSignal } from './TurnEndpointController';
import { createTurnPolicyEndpointGate } from './turnPolicyEndpointGate';
import { loadWebVad } from './loadWebVad.web';
import type { TurnPolicy } from './turnPolicyMachine';

type WebVadLike = Readonly<{
    pause: () => void | Promise<void>;
    start: () => void | Promise<void>;
    destroy?: () => void | Promise<void>;
}>;

type WebVadDetector = {
    readonly vad: WebVadLike;
    readonly captureInvalidated: Promise<void> | undefined;
    readonly minSpeechMs: number;
    readonly redemptionMs: number | null;
    sessionId: string | null;
    clearSpeechSegment: () => void;
    isInterruptionSegmentActive: () => boolean;
    starting: boolean;
    pausing: Promise<void> | null;
};

type WebVadControllerDeps = Readonly<{
    now?: () => number;
    onEndpointSignal?: (signal: TurnEndpointSignal) => void;
    beginSpeechSegment?: (sessionId: string) => Readonly<{
        finish: (signal: TurnEndpointSignal, audio: Float32Array) => void;
        beginPreview: () => ((signal: TurnEndpointSignal, audio: Float32Array) => Promise<RecordedSpeechPreviewDisposition>) | undefined;
    }> | undefined;
    onSpeechActivity?: (sessionId: string) => void;
    onAcousticPause?: (signal: TurnEndpointSignal) => void;
    onSpeechCandidateStart?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => boolean | void;
    onSpeechCandidateFalseAlarm?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => void;
    /**
     * Two-stage hysteresis policy layered above the acoustic VAD. The web VAD
     * surfaces both speech-start and speech-end edges, so the `confirmMs`
     * false-start debounce is applied here: a segment whose start→end span is
     * shorter than `confirmMs` is a false start and emits no endpoint. Defaults
     * to the canonical {@link createTurnPolicyEndpointGate} policy.
     */
    turnPolicy?: Partial<TurnPolicy>;
    /**
     * Optional accessor for the streaming STT's latest partial transcript, so the
     * acoustic `web_vad` endpoint signal carries the in-flight text instead of a
     * hardcoded empty string (transcript-gap / semantic consumers downstream).
     */
    getLatestPartialTranscript?: () => string | null | undefined;
    /** A turn stop pauses the detector until the shared physical capture retires. */
    reuseDuringCapture?: boolean;
}>;

type StartWebVadSessionArgs = Readonly<{
    minSpeechMs: number;
    redemptionMs: number | null;
    sessionId: string;
    /**
     * The canonical capture session. When provided, the VAD consumes its single
     * long-lived, echo-cancelled stream and shared {@link AudioContext} instead
     * of opening its own — closing the web mic split-brain (one acquisition).
     */
    micSession?: MicSession | null;
}>;

type SharedStreamVadOptions = Readonly<{
    audioContext?: AudioContext;
    getStream: () => Promise<MediaStream>;
    pauseStream: (stream: MediaStream) => Promise<void>;
    resumeStream: (stream: MediaStream) => Promise<MediaStream>;
}>;

/**
 * Build the vad-web option overrides that bind the recognizer to the canonical
 * {@link MicSession} stream + {@link AudioContext}. `pauseStream` is a no-op so
 * a VAD pause never stops the shared mic; lifecycle stays owned by the session.
 */
function buildSharedStreamOptions(micSession: MicSession): SharedStreamVadOptions {
    const resolveStream = async (): Promise<MediaStream> => {
        const stream = micSession.getStream();
        if (!stream) {
            throw new Error('web_mic_stream_unavailable');
        }
        return stream;
    };
    const audioContext = micSession.getAudioContext?.() ?? undefined;
    return {
        ...(audioContext ? { audioContext } : {}),
        getStream: resolveStream,
        pauseStream: async () => {
            // Intentionally do not stop the shared canonical stream on VAD pause.
        },
        resumeStream: resolveStream,
    };
}

export type WebVadController = Readonly<{
    isActiveSession: (sessionId: string | null | undefined) => boolean;
    isInterruptionSegmentActive: (sessionId: string) => boolean;
    startSession: (args: StartWebVadSessionArgs) => Promise<boolean>;
    stopSession: (sessionId?: string | null) => Promise<void>;
    finishSpeech: (sessionId: string) => Promise<void>;
}>;

function isDomRuntime(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function normalizeSessionId(sessionId: string | null | undefined): string | null {
    return normalizeNonEmptyString(sessionId);
}

function normalizeDurationMs(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Math.max(0, Math.round(value));
}

async function destroyVadInstance(vad: WebVadLike): Promise<void> {
    try {
        if (typeof vad.destroy === 'function') {
            await vad.destroy();
            return;
        }
        await vad.pause();
    } catch {
        recordVoiceRuntimeFailure('web_vad', 'provider_error', 'capture', 'detector_dispose_failed');
    }
}

export const supportsRecordedVoiceHandsFree = () => true;

export function createWebVadController(deps: WebVadControllerDeps): WebVadController {
    const now = deps.now ?? (() => Date.now());
    let detector: WebVadDetector | null = null;
    let pendingStart: Readonly<{ token: number; sessionId: string }> | null = null;
    let nextToken = 1;
    const turnPolicyEndpointGate = createTurnPolicyEndpointGate({
        ...(deps.turnPolicy ? { policy: deps.turnPolicy } : {}),
        now,
    });

    const clearActiveSession = async (sessionId?: string | null, retainForCapture = false) => {
        const normalizedSessionId = normalizeSessionId(sessionId);
        if (pendingStart && (!normalizedSessionId || pendingStart.sessionId === normalizedSessionId)) {
            pendingStart = null;
        }
        const previous = detector;
        if (!previous || (normalizedSessionId && previous.sessionId !== normalizedSessionId)) {
            return;
        }
        const previousSessionId = previous.sessionId;
        previous.sessionId = null;
        previous.clearSpeechSegment();
        if (previousSessionId) {
            turnPolicyEndpointGate.reset();
            deps.onSpeechCandidateFalseAlarm?.({ sessionId: previousSessionId, source: 'web_vad' });
        }
        // A pending vendor start owns disposal until permission and worklet setup settle.
        if (previous.starting) {
            detector = null;
            return;
        }
        if (retainForCapture && previous.captureInvalidated) {
            const pausing = previous.pausing ?? Promise.resolve().then(() => previous.vad.pause());
            previous.pausing = pausing;
            try {
                await pausing;
            } catch {
                if (detector === previous) {
                    detector = null;
                    await destroyVadInstance(previous.vad);
                }
            } finally {
                previous.pausing = null;
            }
            return;
        }
        detector = null;
        await previous.pausing?.catch(() => {});
        await destroyVadInstance(previous.vad);
    };

    return {
        finishSpeech: async (sessionId) => {
            const current = detector;
            if (!current || current.sessionId !== normalizeSessionId(sessionId) || current.starting || current.pausing) return;
            const pausing = Promise.resolve().then(() => current.vad.pause());
            current.pausing = pausing;
            try {
                await pausing;
                if (detector === current && current.sessionId) {
                    // A pause while idle also clears the detector's pre-speech frames.
                    current.clearSpeechSegment();
                    await current.vad.start();
                }
            } finally {
                if (current.pausing === pausing) current.pausing = null;
            }
        },
        isActiveSession: (sessionId) => !!detector?.sessionId && detector.sessionId === normalizeSessionId(sessionId),
        isInterruptionSegmentActive: sessionId => detector?.sessionId === sessionId
            && detector.isInterruptionSegmentActive(),
        startSession: async ({ minSpeechMs, redemptionMs, sessionId, micSession }) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            if (!normalizedSessionId || !isDomRuntime()) {
                await clearActiveSession();
                return false;
            }

            const captureInvalidated = deps.reuseDuringCapture && micSession?.getAudioContext?.()
                ? micSession.getCaptureInvalidation?.()
                : undefined;
            const minSpeech = normalizeDurationMs(minSpeechMs);
            const redemption = redemptionMs === null ? null : normalizeDurationMs(redemptionMs);
            const reusable = captureInvalidated && detector?.sessionId === null
                && detector.captureInvalidated === captureInvalidated
                && detector.minSpeechMs === minSpeech && detector.redemptionMs === redemption
                ? detector : null;
            const clearing = reusable ? reusable.pausing?.catch(() => {}) : clearActiveSession();
            const token = nextToken++;
            pendingStart = { token, sessionId: normalizedSessionId };
            await clearing;
            if (pendingStart?.token !== token) return false;
            turnPolicyEndpointGate.reset();

            let session: WebVadDetector | null = detector === reusable ? reusable : null;
            try {
                if (!session) {
                    let prepared: WebVadDetector | undefined;
                    if (captureInvalidated) {
                        void captureInvalidated.then(() => {
                            if (pendingStart?.token === token || (prepared && detector === prepared)) {
                                return clearActiveSession();
                            }
                        });
                    }
                    const { MicVAD, assetBaseUrl } = await loadWebVad();
                    if (pendingStart?.token !== token) return false;
                    const sharedStreamOptions = micSession ? buildSharedStreamOptions(micSession) : {};
                    const readSessionId = () => detector === prepared ? prepared?.sessionId : null;
                    let segment: ReturnType<NonNullable<WebVadControllerDeps['beginSpeechSegment']>>;
                    type Preview = NonNullable<ReturnType<NonNullable<typeof segment>['beginPreview']>>;
                    let acoustic: {
                        pause: ((signal: TurnEndpointSignal, audio: Float32Array) => ReturnType<Preview> | void) | undefined;
                        frames: Float32Array[];
                        samples: number;
                        quietMs: number;
                        firstSample: number;
                        startedAt: number;
                        lastSpeechAt: number;
                    } | undefined;
                    let holdsEndpoint = false;
                    let segmentSamples = 0;
                    let rejectedThrough = 0;
                    let wordsRecognized = false;
                    let preSpeechFrames: Float32Array[] = [];
                    const pauseMs = VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.endpointHysteresis.silenceMs;

                    const endpoint = (sessionId: string, durationMs: number | null): TurnEndpointSignal => ({
                        detectedAt: now(),
                        sessionId,
                        source: 'web_vad',
                        transcript: normalizeNonEmptyString(deps.getLatestPartialTranscript?.()) ?? '',
                        durationMs,
                        endpoint: { reason: 'acoustic_endpoint', confidence: null },
                    });

                    const beginAcousticSpeech = (sessionId: string, firstSample: number, firstFrames: Float32Array[] = []) => {
                        const startedAt = now();
                        const preview = segment?.beginPreview();
                        const admitted = preview || deps.onSpeechCandidateStart?.({ sessionId, source: 'web_vad' });
                        holdsEndpoint ||= admitted === true && !!deps.onAcousticPause;
                        acoustic = {
                            pause: preview ?? deps.onAcousticPause,
                            frames: preview ? firstFrames : [],
                            samples: preview ? firstFrames.reduce((count, frame) => count + frame.length, 0) : 0,
                            quietMs: 0,
                            firstSample,
                            startedAt,
                            lastSpeechAt: startedAt,
                        };
                    };

                    const clearSpeechSegment = () => {
                        if (wordsRecognized) vad.setOptions({ minSpeechMs: minSpeech });
                        wordsRecognized = false;
                        segment = undefined;
                        acoustic = undefined;
                        holdsEndpoint = false;
                        segmentSamples = 0;
                        rejectedThrough = 0;
                        preSpeechFrames = [];
                    };

                    const vad: Awaited<ReturnType<typeof MicVAD.new>> = await MicVAD.new({
                        baseAssetPath: assetBaseUrl,
                        onnxWASMBasePath: assetBaseUrl,
                        minSpeechMs: minSpeech,
                        model: 'v5',
                        // Manual Send is the endpoint for this recording.
                        redemptionMs: redemption ?? Infinity,
                        startOnLoad: false,
                        ...(deps.beginSpeechSegment ? { submitUserSpeechOnPause: true } : {}),
                        ...sharedStreamOptions,
                        // Speech-START edge → two-stage machine. The matching speech-end
                        // gates emission so a sub-confirmMs blip opens no turn.
                        onSpeechStart: () => {
                            const sessionId = readSessionId();
                            if (!sessionId) return;
                            turnPolicyEndpointGate.noteSpeechDetected();
                            segment = deps.beginSpeechSegment?.(sessionId);
                            // The last frame is the onset. Prefix trimming stays relative to that frame.
                            segmentSamples = preSpeechFrames.at(-1)?.length ?? 0;
                            beginAcousticSpeech(sessionId, 0, preSpeechFrames);
                            preSpeechFrames = [];
                        },
                        ...(deps.onSpeechActivity || deps.beginSpeechSegment ? {
                            onFrameProcessed: ({ isSpeech }, frame) => {
                                const sessionId = readSessionId();
                                if (!sessionId) return;
                                const speech = isSpeech >= vad.options.positiveSpeechThreshold;
                                if (!acoustic) {
                                    if (deps.beginSpeechSegment || speech) {
                                        preSpeechFrames.push(frame);
                                        // vad-web emits FrameProcessed before SpeechStart and pads with whole prior frames.
                                        const frameMs = frame.length * 1000 / VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.sampleRateHz;
                                        const priorFrames = deps.beginSpeechSegment ? Math.floor(vad.options.preSpeechPadMs / frameMs) : 0;
                                        if (preSpeechFrames.length > priorFrames + 1) preSpeechFrames.shift();
                                    }
                                    return;
                                }
                                segmentSamples += frame.length;
                                if (speech) {
                                    deps.onSpeechActivity?.(sessionId);
                                    if (acoustic.quietMs >= pauseMs) {
                                        beginAcousticSpeech(sessionId, segmentSamples - frame.length);
                                    }
                                    acoustic.quietMs = 0;
                                    acoustic.lastSpeechAt = now();
                                }
                                const pending = acoustic;
                                if (!pending.pause) return;
                                if (segment) {
                                    pending.frames.push(frame);
                                    pending.samples += frame.length;
                                }
                                if (isSpeech >= vad.options.negativeSpeechThreshold) return;
                                pending.quietMs += frame.length * 1000 / VOICE_RUNTIME_DAEMON_STT_PCM_FORMAT.sampleRateHz;
                                if (pending.quietMs < pauseMs) return;

                                const pause = pending.pause;
                                pending.pause = undefined;
                                const audio = new Float32Array(pending.samples);
                                let offset = 0;
                                for (const samples of pending.frames) {
                                    audio.set(samples, offset);
                                    offset += samples.length;
                                }
                                pending.frames = [];
                                const through = segmentSamples;
                                const captured = segment;
                                const result = pause(endpoint(sessionId, pending.lastSpeechAt - pending.startedAt), audio);
                                if (result) void result.then(disposition => {
                                    if (!captured || segment !== captured) return;
                                    if (disposition === 'discarded' && pending.firstSample === rejectedThrough) {
                                        rejectedThrough = through;
                                    }
                                    // Recognised words count even while waiting to decide what they mean.
                                    if ((disposition === 'confirmed' || disposition === 'retained') && !wordsRecognized) {
                                        wordsRecognized = true;
                                        vad.setOptions({ minSpeechMs: 0 });
                                    }
                                });
                            },
                        } : {}),
                        onSpeechEnd: (audio) => {
                            const sessionId = readSessionId();
                            if (!sessionId) return;
                            const finish = segment?.finish;
                            const forwardEndpoint = !deps.onAcousticPause || (holdsEndpoint && segmentSamples > 0);
                            // A later rejection never cuts through an earlier stretch of unclassified or retained speech.
                            const discarded = acoustic && rejectedThrough > acoustic.firstSample;
                            const trim = rejectedThrough ? Math.max(0, audio.length - segmentSamples + rejectedThrough) : 0;
                            clearSpeechSegment();
                            // False-start debounce: drop a segment shorter than confirmMs.
                            if (!turnPolicyEndpointGate.shouldEmitEndpoint()) {
                                deps.onSpeechCandidateFalseAlarm?.({ sessionId, source: 'web_vad' });
                                return;
                            }
                            const signal = endpoint(sessionId, turnPolicyEndpointGate.getLastSegmentDurationMs());
                            if (finish) {
                                if (!discarded) finish(signal, audio.subarray(trim));
                            } else if (forwardEndpoint) deps.onEndpointSignal?.(signal);
                        },
                        onVADMisfire: () => {
                            clearSpeechSegment();
                            const sessionId = readSessionId();
                            if (!sessionId) return;
                            turnPolicyEndpointGate.reset();
                            deps.onSpeechCandidateFalseAlarm?.({ sessionId, source: 'web_vad' });
                        },
                    });

                    if (pendingStart?.token !== token) {
                        await destroyVadInstance(vad);
                        return false;
                    }
                    prepared = { vad, captureInvalidated, minSpeechMs: minSpeech, redemptionMs: redemption,
                        sessionId: null, clearSpeechSegment,
                        isInterruptionSegmentActive: () => holdsEndpoint && segmentSamples > 0,
                        starting: false, pausing: null };
                    session = prepared;
                }
                pendingStart = null;
                session.sessionId = normalizedSessionId;
                session.starting = true;
                detector = session;
                await session.vad.start();
                if (detector !== session) {
                    await destroyVadInstance(session.vad);
                    return false;
                }
                session.starting = false;
                return true;
            } catch {
                if (pendingStart?.token === token || session) {
                    recordVoiceRuntimeFailure('web_vad', 'provider_error', 'capture', 'detector_start_failed');
                }
                if (pendingStart?.token === token) pendingStart = null;
                if (session) {
                    if (detector === session) {
                        detector = null;
                        turnPolicyEndpointGate.reset();
                        deps.onSpeechCandidateFalseAlarm?.({ sessionId: normalizedSessionId, source: 'web_vad' });
                    }
                    await destroyVadInstance(session.vad);
                }
                return false;
            }
        },
        stopSession: (sessionId) => clearActiveSession(sessionId, !!normalizeSessionId(sessionId)),
    };
}
