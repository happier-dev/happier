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

type ActiveWebVadSession = {
    readonly sessionId: string;
    readonly token: number;
    readonly vad: WebVadLike;
    starting: boolean;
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
    let activeSession: ActiveWebVadSession | null = null;
    let pendingStart: Readonly<{ token: number; sessionId: string }> | null = null;
    let nextToken = 1;
    const turnPolicyEndpointGate = createTurnPolicyEndpointGate({
        ...(deps.turnPolicy ? { policy: deps.turnPolicy } : {}),
        now,
    });

    const clearActiveSession = async (sessionId?: string | null) => {
        const normalizedSessionId = normalizeSessionId(sessionId);
        if (pendingStart && (!normalizedSessionId || pendingStart.sessionId === normalizedSessionId)) {
            pendingStart = null;
        }
        if (!activeSession) {
            return;
        }

        if (normalizedSessionId && activeSession.sessionId !== normalizedSessionId) {
            return;
        }

        const previousSession = activeSession;
        activeSession = null;
        turnPolicyEndpointGate.reset();
        deps.onSpeechCandidateFalseAlarm?.({ sessionId: previousSession.sessionId, source: 'web_vad' });
        // A pending vendor start owns disposal until permission and worklet setup settle.
        if (previousSession.starting) return;
        await destroyVadInstance(previousSession.vad);
    };

    return {
        isActiveSession: (sessionId) => activeSession?.sessionId === normalizeSessionId(sessionId),
        startSession: async ({ minSpeechMs, redemptionMs, sessionId, micSession }) => {
            const normalizedSessionId = normalizeSessionId(sessionId);
            if (!normalizedSessionId || !isDomRuntime()) {
                await clearActiveSession();
                return false;
            }

            const clearing = clearActiveSession();
            const token = nextToken++;
            pendingStart = { token, sessionId: normalizedSessionId };
            await clearing;
            if (pendingStart?.token !== token) return false;
            turnPolicyEndpointGate.reset();

            let session: ActiveWebVadSession | undefined;
            try {
                const { MicVAD, assetBaseUrl } = await loadWebVad();
                if (pendingStart?.token !== token) return false;
                const sharedStreamOptions = micSession ? buildSharedStreamOptions(micSession) : {};
                const vad = await MicVAD.new({
                    baseAssetPath: assetBaseUrl,
                    onnxWASMBasePath: assetBaseUrl,
                    minSpeechMs: normalizeDurationMs(minSpeechMs),
                    model: 'v5',
                    redemptionMs: normalizeDurationMs(redemptionMs),
                    startOnLoad: false,
                    ...sharedStreamOptions,
                    // Speech-START edge → two-stage machine. The matching speech-end
                    // gates emission so a sub-confirmMs blip opens no turn.
                    onSpeechStart: () => {
                        if (!activeSession || activeSession.sessionId !== normalizedSessionId || activeSession.token !== token) {
                            return;
                        }
                        turnPolicyEndpointGate.noteSpeechDetected();
                        deps.onSpeechCandidateStart?.({ sessionId: normalizedSessionId, source: 'web_vad' });
                    },
                    onSpeechEnd: () => {
                        if (!activeSession || activeSession.sessionId !== normalizedSessionId || activeSession.token !== token) {
                            return;
                        }
                        // False-start debounce: drop a segment shorter than confirmMs.
                        if (!turnPolicyEndpointGate.shouldEmitEndpoint()) {
                            deps.onSpeechCandidateFalseAlarm?.({ sessionId: normalizedSessionId, source: 'web_vad' });
                            return;
                        }

                        deps.onEndpointSignal({
                            detectedAt: now(),
                            sessionId: normalizedSessionId,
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
                        if (activeSession?.token !== token) return;
                        turnPolicyEndpointGate.reset();
                        deps.onSpeechCandidateFalseAlarm?.({ sessionId: normalizedSessionId, source: 'web_vad' });
                    },
                });

                if (pendingStart?.token !== token) {
                    await destroyVadInstance(vad);
                    return false;
                }
                pendingStart = null;
                session = { sessionId: normalizedSessionId, token, vad, starting: true };
                activeSession = session;
                await vad.start();
                if (activeSession !== session) {
                    await destroyVadInstance(vad);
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
                    if (activeSession === session) {
                        activeSession = null;
                        turnPolicyEndpointGate.reset();
                        deps.onSpeechCandidateFalseAlarm?.({ sessionId: session.sessionId, source: 'web_vad' });
                    }
                    await destroyVadInstance(session.vad);
                }
                return false;
            }
        },
        stopSession: clearActiveSession,
    };
}
