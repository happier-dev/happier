import {
    DEFAULT_ADAPTIVE_INTERRUPTION_IGNORED_PHRASES,
    isDirectedVoiceVisualStop,
    isDirectedVoiceSharedWorkControl,
    isInProtectedSpeechHead,
    resolveBackchannelDecision,
    resolveDirectedVoicePlaybackControl,
    type AdaptiveInterruptionConfig,
    type BackchannelDecision,
    type DirectedVoiceVisualStop,
    type DirectedVoiceSharedWorkControl,
} from '@/voice/runtime/input/resolveBackchannelDecision';
import {
    createTextualEchoGuard,
    type TextualEchoDecision,
    type TextualEchoGuard,
} from '@/voice/runtime/echo/textualEchoGuard';
import type { TurnEndpointSignalSource } from '@/voice/runtime/input/TurnEndpointController';
import {
    turnTakingTelemetry as defaultTurnTakingTelemetry,
    type TurnTakingTelemetry,
    type TurnTakingTelemetrySuppressionReason,
} from '@/voice/input/turnTakingTelemetry';

import type { VoiceConversationRuntimeMachine } from './VoiceConversationRuntimeMachine';
import type {
    VoicePlaybackInterruptionMode,
    VoicePlaybackInterruptionResolution,
} from '@/voice/runtime/playback/VoicePlaybackController';
import { VOICE_RUNTIME_CONFIG_DEFAULTS } from '@/voice/runtime/voiceRuntimeConfigDefaults';

/**
 * Automatic VAD-driven barge-in trigger (L3.T4) — the SINGLE owner of the
 * "user spoke over the assistant" -> interrupt decision for the local path.
 *
 * The T1-T3 turn-taking DECISIONS already exist and are reused verbatim here;
 * this controller only WIRES them into real behavior:
 *
 *  1. Protected-head + backchannel gate (T2): `resolveBackchannelDecision`,
 *     passed the agent's `speakingElapsedMs` so the first window is
 *     non-interruptible, exact acknowledgement phrases never yield the floor,
 *     and measured-brief short utterances are treated as backchannels.
 *  2. Textual echo guard (T3): `createTextualEchoGuard`, so a candidate that is
 *     really the agent hearing its own TTS is dropped.
 *  3. Machine transition: only when the candidate survives both gates AND the
 *     machine is actually `speaking` for the requesting session do we abort TTS
 *     playback and drive the machine through its EXISTING public
 *     `interruptAndRearmListening` API (which enforces the legal transition
 *     table: speaking -> interrupted -> acquiring_mic -> listening).
 *
 * Playback abort is injected (`abortPlayback`) rather than reaching into the TTS
 * controller, so this module stays provider-agnostic and does not edit
 * `voice/output/**`. The engine wires `abortPlayback` to its playback
 * controller's `interrupt()`, which fires the registered stopper -> the TTS
 * controller's own `abort()`.
 */

export type VoiceBargeInSignal = Readonly<{
    sessionId: string;
    source: TurnEndpointSignalSource;
    /** Candidate user transcript captured while the agent was speaking. */
    transcript: string | null | undefined;
    /** How long the agent has been speaking, in ms (drives the protected head). */
    speakingElapsedMs: number;
    /** Spoken duration of the candidate utterance, if measured. */
    durationMs?: number | null;
    /** STT confidence of the candidate utterance, if available. */
    confidence?: number | null;
    /** Defaults to enabled; pass false to short-circuit (settings-driven). */
    bargeInEnabled?: boolean;
    /** A short spoken decision for a request already presented to this person. */
    answersPresentedRequest?: boolean;
    onStopSharedWork?: (control: 'stop' | DirectedVoiceVisualStop) => void | Promise<void>;
    /** A directed command for the shared controls, after rejecting playback echo. */
    onControlSharedWork?: (control: DirectedVoiceSharedWorkControl) => Promise<boolean>;
}>;

type PlaybackSpeech = Readonly<{
    evaluateEcho: TextualEchoGuard['evaluate'];
    isPlaybackCurrent: () => boolean;
}>;

export type VoiceBargeInController = Readonly<{
    /** Record what the agent has spoken of its reply (feeds the echo guard). */
    onTtsStarted: (ttsText: string | null | undefined, startsReply?: boolean) => void;
    /** Record that the agent stopped speaking. */
    onTtsStopped: () => void;
    onUserSpeechCandidate: (input: Readonly<{
        sessionId: string;
        bargeInEnabled?: boolean;
        speakingElapsedMs?: number;
    }>) => Readonly<{
        status: 'candidate';
        playback: VoicePlaybackInterruptionMode;
        isCurrent: () => boolean;
    }> | Readonly<{ status: 'ignored' }>;
    noteSpeechActivity: (sessionId: string) => void;
    onInterimTranscript: (signal: VoiceBargeInSignal, playbackSpeech?: PlaybackSpeech) => 'confirmed' | 'discarded' | 'rejected' | 'short' | 'defer' | 'inactive';
    cancelUserSpeechCandidate: (input: Readonly<{ sessionId: string }>) => void;
    /**
     * Evaluate a user-speech-during-playback signal and, if it is a real
     * barge-in, abort playback + interrupt + rearm. Returns once any rearm has
     * settled so callers can sequence follow-up work.
     */
    capturePlaybackSpeech: (isPlaybackCurrent: () => boolean) => PlaybackSpeech;
    handleUserSpeechDuringPlayback: (signal: VoiceBargeInSignal, playbackSpeech?: PlaybackSpeech) => Promise<'ignored' | 'held_shared_work' | 'stop_only' | 'submit'>;
}>;

type VoiceBargeInControllerDeps = Readonly<{
    machine: VoiceConversationRuntimeMachine;
    playback: Readonly<{
        beginInterruptionCandidate: () => VoicePlaybackInterruptionMode;
        resolveInterruptionCandidate: (resolution: VoicePlaybackInterruptionResolution) => void;
    }>;
    /** Provider-neutral local side effects (for example heard-text truncation) captured before destructive stop. */
    onConfirmedInterruption?: () => void;
    /** Starts/rearms capture for the rearm leg of the interrupt. */
    startListening: (signal?: AbortSignal) => Promise<void>;
    telemetry?: TurnTakingTelemetry;
    now?: () => number;
    /** Backchannel/echo overrides; defaults applied when absent. */
    adaptiveConfig?: AdaptiveInterruptionConfig;
    echoGuard?: TextualEchoGuard;
    candidateMaxMs?: number;
    setTimer?: (task: () => void, waitMs: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}>;

const BACKCHANNEL_REASON_TO_TELEMETRY: Record<string, TurnTakingTelemetrySuppressionReason> = {
    empty_transcript: 'empty_transcript',
    phrase_match: 'phrase_match',
    min_words: 'min_words',
    low_confidence: 'low_confidence',
    protected_head: 'protected_head',
};

function resolveEchoTelemetryReason(decision: Extract<TextualEchoDecision, { kind: 'drop' }>): 'text_overlap' | 'tts_just_started' {
    return decision.reason === 'text_overlap' ? 'text_overlap' : 'tts_just_started';
}

export function createVoiceBargeInController(deps: VoiceBargeInControllerDeps): VoiceBargeInController {
    const telemetry = deps.telemetry ?? defaultTurnTakingTelemetry;
    const now = deps.now ?? (() => Date.now());
    const echoGuard = deps.echoGuard ?? createTextualEchoGuard({ now });
    const adaptiveConfig: AdaptiveInterruptionConfig = deps.adaptiveConfig ?? {
        ignoredPhrases: DEFAULT_ADAPTIVE_INTERRUPTION_IGNORED_PHRASES,
    };
    const setTimer = deps.setTimer ?? ((task, waitMs) => setTimeout(task, waitMs));
    const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer));
    const candidateMaxMs = Math.max(1, Math.floor(
        deps.candidateMaxMs ?? VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.interruption.candidateMaxMs,
    ));
    type Candidate = {
        sessionId: string;
        playback: VoicePlaybackInterruptionMode;
        lastSpeechAt: number;
        timer?: ReturnType<typeof setTimeout>;
    };
    let candidate: Candidate | null = null;

    const clearCandidate = (
        resolution: VoicePlaybackInterruptionResolution,
        expectedSessionId?: string,
    ): boolean => {
        const active = candidate;
        if (!active || (expectedSessionId && active.sessionId !== expectedSessionId)) return false;
        candidate = null;
        if (active.timer !== undefined) clearTimer(active.timer);
        deps.playback.resolveInterruptionCandidate(resolution);
        return true;
    };

    const scheduleCandidateExpiry = (active: Candidate, delay: number): void => {
        active.timer = setTimer(() => {
            if (candidate !== active) return;
            const remaining = candidateMaxMs - (now() - active.lastSpeechAt);
            if (remaining > 0) scheduleCandidateExpiry(active, remaining);
            else clearCandidate('false_alarm', active.sessionId);
        }, delay);
    };

    const beginCandidate = (input: Readonly<{ sessionId: string; bargeInEnabled?: boolean }>) => {
        if (input.bargeInEnabled === false) return { status: 'ignored' as const };
        const sessionId = String(input.sessionId ?? '').trim();
        const snapshot = deps.machine.getSnapshot();
        if (!sessionId || snapshot.state !== 'speaking' || snapshot.controlSessionId !== sessionId) {
            return { status: 'ignored' as const };
        }
        let active = candidate;
        if (active?.sessionId !== sessionId) {
            clearCandidate('false_alarm');
            active = { sessionId, playback: deps.playback.beginInterruptionCandidate(), lastSpeechAt: now() };
            candidate = active;
            scheduleCandidateExpiry(active, candidateMaxMs);
        }
        return { status: 'candidate' as const, playback: active.playback, isCurrent: () => candidate === active };
    };

    const rejectsEcho = (signal: VoiceBargeInSignal, playbackSpeech?: PlaybackSpeech): boolean => {
        const decision = (playbackSpeech?.evaluateEcho ?? echoGuard.evaluate)(signal.transcript);
        if (decision.kind !== 'drop') return false;
        telemetry.recordEchoSuppressed({ sessionId: signal.sessionId, reason: resolveEchoTelemetryReason(decision) });
        return true;
    };

    const readBackchannelReason = (
        signal: VoiceBargeInSignal,
        control: ReturnType<typeof resolveDirectedVoicePlaybackControl>,
        controlledSharedWork?: boolean,
    ): Extract<BackchannelDecision, { isBackchannel: true }>['reason'] | null => {
        if (controlledSharedWork || control === 'stop' || control === 'stop_speaking' || control === 'stop_then_request'
            || signal.answersPresentedRequest) return null;
        const decision = resolveBackchannelDecision({
            config: adaptiveConfig,
            transcript: signal.transcript,
            durationMs: signal.durationMs,
            confidence: signal.confidence,
            speaking: { speakingElapsedMs: signal.speakingElapsedMs },
        });
        if (!decision.isBackchannel) return null;
        telemetry.recordBackchannelSuppressed({
            sessionId: signal.sessionId,
            reason: BACKCHANNEL_REASON_TO_TELEMETRY[decision.reason] ?? 'min_words',
        });
        return decision.reason;
    };

    const confirmPlaybackInterruption = (signal: VoiceBargeInSignal): void => {
        try {
            deps.onConfirmedInterruption?.();
        } catch {
            // Transcript/telemetry side effects cannot prevent media cancellation.
        }
        clearCandidate('confirmed', signal.sessionId);
        telemetry.recordBargeIn({ sessionId: signal.sessionId, source: signal.source });
        echoGuard.onTtsStopped();
    };

    const rearm = (controlSessionId: string) => deps.machine.interruptAndRearmListening({
        controlSessionId,
        startListening: deps.startListening,
    });

    return {
        onTtsStarted: (ttsText, startsReply) => {
            echoGuard.onTtsStarted(ttsText, startsReply);
        },
        onTtsStopped: () => {
            clearCandidate('false_alarm');
            echoGuard.onTtsStopped();
        },
        onUserSpeechCandidate: (input) => {
            if (input.speakingElapsedMs !== undefined
                && isInProtectedSpeechHead(input.speakingElapsedMs, adaptiveConfig.gate?.protectedHeadMs)) {
                return { status: 'ignored' };
            }
            return beginCandidate(input);
        },
        noteSpeechActivity: (sessionId) => {
            if (candidate?.sessionId === sessionId) candidate.lastSpeechAt = now();
        },
        onInterimTranscript: (signal, playbackSpeech) => {
            const active = candidate?.sessionId === signal.sessionId && (playbackSpeech?.isPlaybackCurrent() ?? true)
                ? candidate : null;
            if (signal.bargeInEnabled === false || (!active && !playbackSpeech)) return 'inactive';
            if (rejectsEcho(signal, playbackSpeech)) return 'discarded';
            if (active) active.lastSpeechAt = now();
            const control = resolveDirectedVoicePlaybackControl(signal.transcript ?? '');
            // Shared-work controls still execute on the completed utterance.
            if (isDirectedVoiceVisualStop(control) || isDirectedVoiceSharedWorkControl(control)) return 'defer';
            const backchannelReason = readBackchannelReason(signal, control);
            if (backchannelReason === 'phrase_match') return 'discarded';
            if (backchannelReason === 'min_words' || backchannelReason === 'protected_head') return 'short';
            if (backchannelReason) return 'rejected';
            if (!active) return 'defer';
            confirmPlaybackInterruption(signal);
            void rearm(signal.sessionId);
            return 'confirmed';
        },
        cancelUserSpeechCandidate: ({ sessionId }) => {
            clearCandidate('false_alarm', String(sessionId ?? '').trim());
        },
        capturePlaybackSpeech: (isPlaybackCurrent) => ({ evaluateEcho: echoGuard.captureEvaluation(), isPlaybackCurrent }),
        handleUserSpeechDuringPlayback: async (signal, playbackSpeech) => {
            if (signal.bargeInEnabled === false) {
                return 'ignored';
            }

            const sessionId = String(signal.sessionId ?? '').trim();
            if (!sessionId || deps.machine.getSnapshot().controlSessionId !== sessionId) return 'ignored';

            const isSpeaking = () => {
                const snapshot = deps.machine.getSnapshot();
                return snapshot.state === 'speaking' && snapshot.controlSessionId === sessionId
                    && (playbackSpeech?.isPlaybackCurrent() ?? true);
            };
            const speaking = isSpeaking();
            if (!speaking && !playbackSpeech) return 'ignored';
            if (speaking) beginCandidate({ sessionId, bargeInEnabled: signal.bargeInEnabled });
            const dismissCandidate = () => {
                if (isSpeaking()) clearCandidate('false_alarm', sessionId);
            };

            // Recorded recognition can finish after the audible reply has settled.
            if (rejectsEcho(signal, playbackSpeech)) {
                dismissCandidate();
                return 'ignored';
            }

            const control = resolveDirectedVoicePlaybackControl(signal.transcript ?? '');
            if (isDirectedVoiceVisualStop(control) && signal.onStopSharedWork) {
                dismissCandidate();
                await signal.onStopSharedWork(control);
                return 'ignored';
            }
            if (control === 'stop') void signal.onStopSharedWork?.(control);
            const controlledSharedWork = isDirectedVoiceSharedWorkControl(control) && await signal.onControlSharedWork?.(control);
            if (control === 'continue' && controlledSharedWork) {
                dismissCandidate();
                return 'ignored';
            }
            const stopOnly = control === 'stop' || control === 'stop_speaking';
            if (readBackchannelReason(signal, control, controlledSharedWork)) {
                dismissCandidate();
                return 'ignored';
            }

            if (playbackSpeech && !isSpeaking()) {
                return controlledSharedWork || stopOnly ? 'stop_only' : 'submit';
            }

            confirmPlaybackInterruption(signal);
            if (controlledSharedWork) return 'held_shared_work';
            await rearm(sessionId);
            return stopOnly ? 'stop_only' : 'submit';
        },
    };
}
