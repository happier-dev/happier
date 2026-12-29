import type { MicSession } from '@/voice/runtime/mic/MicSession';
import { recordVoiceRuntimeFailure } from '@/voice/runtime/voiceRuntimeFailureCode';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';

import type { TurnEndpointSignal } from './TurnEndpointController';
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
    readonly redemptionMs: number;
    sessionId: string | null;
    starting: boolean;
    pausing: Promise<void> | null;
};

type WebVadControllerDeps = Readonly<{
    now?: () => number;
    onEndpointSignal: (signal: TurnEndpointSignal) => void;
    onSpeechCandidateStart?: (input: Readonly<{ sessionId: string; source: 'web_vad' }>) => void;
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
    redemptionMs: number;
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
    startSession: (args: StartWebVadSessionArgs) => Promise<boolean>;
    stopSession: (sessionId?: string | null) => Promise<void>;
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
            const pausing = Promise.resolve().then(() => previous.vad.pause());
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
        isActiveSession: (sessionId) => !!detector?.sessionId && detector.sessionId === normalizeSessionId(sessionId),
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
            const redemption = normalizeDurationMs(redemptionMs);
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
                    const vad = await MicVAD.new({
                        baseAssetPath: assetBaseUrl,
                        onnxWASMBasePath: assetBaseUrl,
                        minSpeechMs: minSpeech,
                        model: 'v5',
                        redemptionMs: redemption,
                        startOnLoad: false,
                        ...sharedStreamOptions,
                        // Speech-START edge → two-stage machine. The matching speech-end
                        // gates emission so a sub-confirmMs blip opens no turn.
                        onSpeechStart: () => {
                            const sessionId = readSessionId();
                            if (!sessionId) return;
                            turnPolicyEndpointGate.noteSpeechDetected();
                            deps.onSpeechCandidateStart?.({ sessionId, source: 'web_vad' });
                        },
                        onSpeechEnd: () => {
                            const sessionId = readSessionId();
                            if (!sessionId) return;
                            // False-start debounce: drop a segment shorter than confirmMs.
                            if (!turnPolicyEndpointGate.shouldEmitEndpoint()) {
                                deps.onSpeechCandidateFalseAlarm?.({ sessionId, source: 'web_vad' });
                                return;
                            }

                            deps.onEndpointSignal({
                                detectedAt: now(),
                                sessionId,
                                source: 'web_vad',
                                transcript: normalizeNonEmptyString(deps.getLatestPartialTranscript?.()) ?? '',
                                // Speech-segment span (start → endpoint) measured by the
                                // two-stage gate, so the downstream barge-in duration gate
                                // can demote a short acknowledgement instead of treating
                                // every endpoint as duration-unknown.
                                durationMs: turnPolicyEndpointGate.getLastSegmentDurationMs(),
                                endpoint: { reason: 'acoustic_endpoint', confidence: null },
                            });
                        },
                        onVADMisfire: () => {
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
                        sessionId: null, starting: false, pausing: null };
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
