import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { t } from '@/text';

export function presentsVoiceCallStatus(voice: Pick<VoiceAttemptControlProjection, 'live' | 'ended' | 'runningElsewhere'>): boolean {
    return voice.live || Boolean(voice.ended) || voice.runningElsewhere === true;
}

type CaptionedState = 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'interrupted' | 'reconnecting';
const CAPTIONED: ReadonlySet<string> = new Set<CaptionedState>(['connecting', 'listening', 'transcribing', 'thinking', 'speaking', 'interrupted', 'reconnecting']);

/** Failures caption with the projection's own reason (how to unblock, or why it failed). */
const FAILED: ReadonlySet<string> = new Set(['permission_required', 'error']);

/** States in which what the call needs matters more than the last thing said. */
const CALL_FIRST: ReadonlySet<string> = new Set(['connecting', 'ending', 'reconnecting', 'permission_required', 'error']);

type CaptionFacts = Pick<VoiceAttemptControlProjection, 'live' | 'muted' | 'surfaceState' | 'captionLabel'>
    & Partial<Pick<VoiceAttemptControlProjection, 'statusWord' | 'statusCell' | 'canCommitInput' | 'capturing' | 'awaitingSend' | 'inputToComposer' | 'hearsWhileSpeaking' | 'failureMessage' | 'homeUnreachable' | 'runningElsewhere'>>
    & Readonly<{ publicPresentation?: Readonly<{ failureTitle?: string; failureMessage?: string | null }> | null }>;

/** The call does not hear the person until this reply is done. */
const waitsForReply = (voice: CaptionFacts): boolean => voice.surfaceState === 'thinking'
    && voice.canCommitInput === false && voice.capturing !== true;

/** What finishes the turn while the call waits on the person: their words are sent, or join the composer. */
export function resolveVoiceAwaitingSendCaption(voice: Pick<VoiceAttemptControlProjection, 'inputToComposer'>): string {
    return t(voice.inputToComposer ? 'voicePresence.captions.listeningInsert' : 'voicePresence.captions.listeningSend');
}

export function resolveVoiceListeningNotice(voice: CaptionFacts): string | null {
    return voice.live && (voice.surfaceState === 'listening' || voice.surfaceState === 'live') && !voice.muted
        ? voice.failureMessage ?? null : null;
}

/**
 * The call state's one helpful line (lab `voice-presence` captions): a failure's reason from the
 * projection (`captionLabel`) wins, then a waiting request (the status word already says Needs you, so
 * the caption cannot report the phase beneath it, and Mute shows itself on its own button), then
 * muted, otherwise the conversing/connection state's caption.
 * A call waiting on Send says so: silence alone never ends the person's turn there.
 * While the Home doesn't answer, Connecting says that: the call can't go on until it does. Otherwise it
 * says first that Voice does not listen yet, because words said now can be lost. To a bound Session it
 * also reads its instructions (lab `b-voice C`, D38): one caption inside the existing connecting state, not a new
 * lifecycle step. `targetName` is null in global mode.
 */
export function resolveVoicePresenceCaption(voice: CaptionFacts, targetName: string | null = null): string | null {
    if (voice.surfaceState === 'ending') return t('voiceAssistant.ending');
    if (voice.runningElsewhere || FAILED.has(voice.surfaceState)) return voice.captionLabel.trim() || null;
    if (voice.homeUnreachable) return voice.homeUnreachable;
    if (voice.live && voice.statusCell === 'needs_you') return t('voicePresence.captions.needsYou');
    if (voice.live && voice.muted) return t('voicePresence.captions.muted');
    const notice = resolveVoiceListeningNotice(voice);
    if (notice) return notice;
    if (voice.awaitingSend) return resolveVoiceAwaitingSendCaption(voice);
    if (voice.surfaceState === 'live') return voice.captionLabel.trim() || null;
    if (voice.live && waitsForReply(voice)) return t('voicePresence.captions.thinkingInputUnavailable');
    if (voice.surfaceState === 'speaking' && voice.hearsWhileSpeaking === false) return t('voicePresence.captions.speakingNotHeard');
    if (voice.surfaceState === 'connecting' && targetName) {
        return joinHappierFacts(t('voicePresence.captions.connecting'), t('sessionVoice.preparing', { name: targetName }));
    }
    if (CAPTIONED.has(voice.surfaceState)) return t(`voicePresence.captions.${voice.surfaceState as CaptionedState}`);
    return null;
}

/** Why a call failed, when the failure has no short word of its own: in a bar it takes the place of the bare "Error". */
export function resolveVoiceUnnamedFailure(voice: CaptionFacts): string | null {
    const { publicPresentation } = voice;
    return voice.surfaceState === 'error' && !publicPresentation?.failureTitle ? publicPresentation?.failureMessage?.trim() || null : null;
}

/**
 * A bar's line for the state. A failure with its own short word already says why there; its sentence reads whole in the card.
 * A state whose one line is its own word ("Ending…") has said it in the word.
 */
export function resolveVoiceBarCaption(voice: CaptionFacts, targetName: string | null = null): string | null {
    if (!voice.runningElsewhere && FAILED.has(voice.surfaceState) && voice.publicPresentation?.failureTitle) return null;
    const caption = resolveVoicePresenceCaption(voice, targetName);
    return caption === voice.statusWord ? null : caption;
}

/**
 * The compact containers' quiet second line: while the call itself needs attention (muted, opening,
 * reconnecting, blocked, failed) that caption — never the stale last line, which would read as if
 * the call were fine; otherwise the last line said, or — bound to a Session — who you are talking to
 * ("Talking to Release captain", lab `b-voice I`; just its name once the call has ended), or the caption until
 * there is one. On that Session's own page the page already names it, so the state's caption reads instead.
 */
export function resolveVoiceCompactLine(
    voice: CaptionFacts,
    latestTranscriptText: string | null,
    targetName: string | null = null,
    options?: Readonly<{ targetOnScreen?: boolean }>,
): Readonly<{ kind: 'caption' | 'transcript'; text: string }> | null {
    const notice = resolveVoiceListeningNotice(voice);
    if (notice) return { kind: 'caption', text: notice };
    const caption = resolveVoiceBarCaption(voice, targetName);
    const callFirst = (voice.live && (voice.muted || voice.awaitingSend === true || voice.statusCell === 'needs_you'
        || waitsForReply(voice))) || voice.runningElsewhere || CALL_FIRST.has(voice.surfaceState);
    if (callFirst) return caption ? { kind: 'caption', text: caption } : null;
    const line = latestTranscriptText?.trim();
    if (line) return { kind: 'transcript', text: line };
    // Once the call has ended the target is only named: "Talking to …" would claim Voice is still on it.
    if (targetName && options?.targetOnScreen !== true) return { kind: 'caption', text: voice.live ? t('sessionVoice.talkingTo', { name: targetName }) : targetName };
    return caption ? { kind: 'caption', text: caption } : null;
}

/** A sentence end (with any closing quote or bracket) followed by more words. */
const SENTENCE_BREAK = /[.!?…][”’"')\]]*\s+(?=\S)/g;

/**
 * The newest sentence of a transcript line, for a one-line glimpse that cannot ellipsize its head
 * (web): the island shows what was just said, not how the line began. `tail` marks that earlier
 * words were left out.
 */
export function resolveVoiceTranscriptTail(text: string): Readonly<{ text: string; tail: boolean }> {
    const line = text.trim();
    let start = 0;
    for (const match of line.matchAll(SENTENCE_BREAK)) start = (match.index ?? 0) + match[0].length;
    return start > 0 ? { text: line.slice(start), tail: true } : { text: line, tail: false };
}
