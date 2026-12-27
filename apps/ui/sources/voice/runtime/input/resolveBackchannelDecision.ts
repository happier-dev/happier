import { VOICE_RUNTIME_CONFIG_DEFAULTS } from '@/voice/runtime/voiceRuntimeConfigDefaults';

import {
    countInterruptionWords,
    normalizeInterruptionTranscript,
} from './normalizeInterruptionTranscript';

/**
 * Tunable thresholds for the contextual backchannel / false-barge filter.
 *
 * Applies only to interruption during assistant playback: short, low-word, low-confidence
 * utterances (and anything inside the agent's protected speaking head) are
 * treated as backchannels and do not yield the floor. The phrase list remains
 * an additional fast-path for very short acknowledgements.
 */
export type BackchannelGate = Readonly<{
    /** Utterances with at most this many words are candidate backchannels. */
    maxWords: number;
    /** Utterances no longer than this (when duration is known) are candidate backchannels. */
    maxDurationMs: number;
    /** While the agent is speaking, the first window is non-interruptible. */
    protectedHeadMs: number;
    /** Optional STT-confidence floor; below it a short utterance is treated as noise. */
    minConfidence: number | null;
}>;

export type AdaptiveInterruptionConfig = Readonly<{
    ignoredPhrases: readonly string[];
    /** Optional gate overrides; defaults applied when absent. */
    gate?: Partial<BackchannelGate>;
}>;

export const DEFAULT_ADAPTIVE_INTERRUPTION_IGNORED_PHRASES = Object.freeze([
    'yeah',
    'ok',
    'okay',
    'mhm',
    'uh huh',
    'uhuh',
    'mm hmm',
    'mmhmm',
]);

export type DirectedVoicePlaybackControl =
    | 'stop' | 'stop_speaking' | 'pause' | 'take_over' | 'continue' | 'hang_up' | 'stop_watching' | 'stop_sharing';

export type DirectedVoiceVisualStop = Extract<DirectedVoicePlaybackControl, 'stop_watching' | 'stop_sharing'>;
export type DirectedVoiceSharedWorkControl = Extract<DirectedVoicePlaybackControl, 'pause' | 'take_over' | 'continue'>;

export function isDirectedVoiceVisualStop(control: unknown): control is DirectedVoiceVisualStop {
    return control === 'stop_watching' || control === 'stop_sharing';
}

export function isDirectedVoiceSharedWorkControl(control: unknown): control is DirectedVoiceSharedWorkControl {
    return control === 'pause' || control === 'take_over' || control === 'continue';
}

const DIRECTED_PLAYBACK_CONTROL_PHRASES: ReadonlyMap<string, DirectedVoicePlaybackControl> = new Map([
    ['stop', 'stop'],
    ['stop speaking', 'stop_speaking'],
    ['please stop', 'stop'],
    ['stop please', 'stop'],
    ['pause', 'pause'],
    ['please pause', 'pause'],
    ['take over', 'take_over'],
    ['let me take over', 'take_over'],
    ['take control', 'take_over'],
    ['let me take control', 'take_over'],
    ['continue', 'continue'],
    ['end the call', 'hang_up'],
    ['hang up', 'hang_up'],
    ['please hang up', 'hang_up'],
    ['stop watching', 'stop_watching'],
    ['stop sharing', 'stop_sharing'],
    ['stopp', 'stop'],
    ['pausieren', 'pause'],
    ['übernimm', 'take_over'],
    ['leg auf', 'hang_up'],
    ['hör auf zuzusehen', 'stop_watching'],
    ['beende die freigabe', 'stop_sharing'],
    ['arrête de parler', 'stop_speaking'],
    ['fais une pause', 'pause'],
    ['je prends la main', 'take_over'],
    ['raccroche', 'hang_up'],
    ['arrête de regarder', 'stop_watching'],
    ['arrête le partage', 'stop_sharing'],
    ['deja de hablar', 'stop_speaking'],
    ['pausa', 'pause'],
    ['déjame tomar el control', 'take_over'],
    ['cuelga', 'hang_up'],
    ['deja de mirar', 'stop_watching'],
    ['deja de compartir', 'stop_sharing'],
    ['hou op met praten', 'stop_speaking'],
    ['pauzeer', 'pause'],
    ['ik neem over', 'take_over'],
    ['hang op', 'hang_up'],
    ['stop met kijken', 'stop_watching'],
    ['stop met delen', 'stop_sharing'],
    ['話すのをやめて', 'stop_speaking'],
    ['一時停止して', 'pause'],
    ['操作を代わって', 'take_over'],
    ['通話を終了して', 'hang_up'],
    ['見るのをやめて', 'stop_watching'],
    ['共有を停止して', 'stop_sharing'],
    ['别说了', 'stop_speaking'],
    ['暂停', 'pause'],
    ['我来接管', 'take_over'],
    ['挂断', 'hang_up'],
    ['停止观看', 'stop_watching'],
    ['停止共享', 'stop_sharing'],
    // Plain stop and continue in the other App languages. Some share a word.
    ['weiter', 'continue'],
    ['mach weiter', 'continue'],
    ['ga door', 'continue'],
    ['ga verder', 'continue'],
    ['arrête', 'stop'],
    ['arrêtez', 'stop'],
    ['continuez', 'continue'],
    ['para', 'stop'],
    ['detente', 'stop'],
    ['continúa', 'continue'],
    ['sigue', 'continue'],
    ['fermati', 'stop'],
    ['ferma', 'stop'],
    ['continua', 'continue'],
    ['pare', 'stop'],
    ['continuar', 'continue'],
    ['стоп', 'stop'],
    ['остановись', 'stop'],
    ['остановитесь', 'stop'],
    ['продолжай', 'continue'],
    ['продолжайте', 'continue'],
    ['zatrzymaj się', 'stop'],
    ['zatrzymaj', 'stop'],
    ['przestań', 'stop'],
    ['kontynuuj', 'continue'],
    ['atura', 'stop'],
    ['continueu', 'continue'],
    ['止めて', 'stop'],
    ['やめて', 'stop'],
    ['ストップ', 'stop'],
    ['続けて', 'continue'],
    ['停', 'stop'],
    ['停下', 'stop'],
    ['停止', 'stop'],
    ['继续', 'continue'],
    ['繼續', 'continue'],
]);

export function resolveDirectedVoicePlaybackControl(
    transcript: string,
): DirectedVoicePlaybackControl | 'stop_then_request' | null {
    const words = transcript.trim();
    // Try the complete command first. Quote marks stay meaningful.
    if (/^[\p{L}\p{M}\s]+[.!?。！？]*$/u.test(words)) {
        const control = DIRECTED_PLAYBACK_CONTROL_PHRASES.get(normalizeInterruptionTranscript(words));
        if (control) return control;
    }
    // A standalone Stop followed by a clause keeps that clause in the person's turn.
    // Accept a spoken conjunction or an explicit punctuation boundary, never a partial word.
    const clause = /^([\p{L}\p{M}\s]+?)(?:\s*[,.;!?、，。；！？]\s*|\s+(?:and|und|en|et|y|e|и|i)\s+|(?:然后|然後|それから|そして))(?=[\p{L}\p{N}])/iu.exec(words);
    if (!clause) return null;
    const prefix = DIRECTED_PLAYBACK_CONTROL_PHRASES.get(normalizeInterruptionTranscript(clause[1]));
    return prefix === 'stop' ? 'stop_then_request' : null;
}

/**
 * Documented, testable default gate thresholds (research-backed). Sourced from
 * the canonical voice runtime config owner so the threshold lives in one place
 * (no magic numbers at call sites).
 */
export const DEFAULT_BACKCHANNEL_GATE: BackchannelGate = Object.freeze({
    maxWords: VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.backchannelGate.maxWords,
    maxDurationMs: VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.backchannelGate.maxDurationMs,
    protectedHeadMs: VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.backchannelGate.protectedHeadMs,
    minConfidence: VOICE_RUNTIME_CONFIG_DEFAULTS.turnTaking.backchannelGate.minConfidence,
});

export function isInProtectedSpeechHead(speakingElapsedMs: number, protectedHeadMs = DEFAULT_BACKCHANNEL_GATE.protectedHeadMs): boolean {
    return speakingElapsedMs >= 0 && speakingElapsedMs < protectedHeadMs;
}

export type BackchannelDecision =
    | Readonly<{
        isBackchannel: true;
        reason: 'empty_transcript' | 'phrase_match' | 'min_words' | 'low_confidence' | 'protected_head';
    }>
    | Readonly<{
        isBackchannel: false;
    }>;

function resolveGate(config: AdaptiveInterruptionConfig): BackchannelGate {
    const gate = config.gate;
    if (!gate) {
        return DEFAULT_BACKCHANNEL_GATE;
    }
    return {
        maxWords: typeof gate.maxWords === 'number' ? gate.maxWords : DEFAULT_BACKCHANNEL_GATE.maxWords,
        maxDurationMs: typeof gate.maxDurationMs === 'number' ? gate.maxDurationMs : DEFAULT_BACKCHANNEL_GATE.maxDurationMs,
        protectedHeadMs: typeof gate.protectedHeadMs === 'number' ? gate.protectedHeadMs : DEFAULT_BACKCHANNEL_GATE.protectedHeadMs,
        minConfidence: typeof gate.minConfidence === 'number' ? gate.minConfidence : DEFAULT_BACKCHANNEL_GATE.minConfidence,
    };
}

function buildPhraseSet(ignoredPhrases: readonly string[]): ReadonlySet<string> {
    return new Set(
        ignoredPhrases
            .map((phrase) => normalizeInterruptionTranscript(phrase))
            .filter((phrase) => phrase.length > 0),
    );
}

/**
 * Decide whether a candidate user utterance is a non-interruptible backchannel.
 *
 * Order of checks:
 *  1. empty transcript → backchannel (nothing to submit).
 *  2. while the agent is speaking, inside the protected head → backchannel.
 *  3. exact phrase-list membership → backchannel (fast-path).
 *  4. short (≤ maxWords) low-confidence utterances → backchannel/noise when
 *     confidence is known and below the optional floor.
 *  5. short (≤ maxWords) AND measured short-enough (≤ maxDurationMs) → backchannel.
 *     Unknown duration is not enough to demote a finalized STT turn because
 *     finalized fallback sources often cannot measure the spoken span.
 * With no active playback, any non-empty final is ordinary user input.
 */
export function resolveBackchannelDecision(args: Readonly<{
    config: AdaptiveInterruptionConfig;
    transcript?: string | null;
    /** Spoken duration of the candidate utterance, if measured. */
    durationMs?: number | null;
    /** STT confidence of the candidate utterance, if available. */
    confidence?: number | null;
    /** Barge-in context. Use null elapsed time once sustained speech has confirmed the interruption. */
    speaking?: Readonly<{ speakingElapsedMs: number | null }> | null;
}>): BackchannelDecision {
    const normalized = normalizeInterruptionTranscript(args.transcript);
    if (!normalized) {
        return { isBackchannel: true, reason: 'empty_transcript' };
    }

    if (!args.speaking) return { isBackchannel: false };

    const gate = resolveGate(args.config);

    const { speakingElapsedMs } = args.speaking;
    if (speakingElapsedMs !== null && isInProtectedSpeechHead(speakingElapsedMs, gate.protectedHeadMs)) {
        return { isBackchannel: true, reason: 'protected_head' };
    }

    if (buildPhraseSet(args.config.ignoredPhrases).has(normalized)) {
        return { isBackchannel: true, reason: 'phrase_match' };
    }

    const wordCount = countInterruptionWords(normalized);
    const withinWordGate = wordCount <= gate.maxWords;
    const durationKnown = typeof args.durationMs === 'number' && Number.isFinite(args.durationMs);

    if (withinWordGate) {
        if (
            typeof gate.minConfidence === 'number'
            && typeof args.confidence === 'number'
            && Number.isFinite(args.confidence)
            && args.confidence < gate.minConfidence
        ) {
            return { isBackchannel: true, reason: 'low_confidence' };
        }
        if (durationKnown && (args.durationMs as number) <= gate.maxDurationMs) {
            return { isBackchannel: true, reason: 'min_words' };
        }
    }

    return { isBackchannel: false };
}
