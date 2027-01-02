import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import type { VoiceSurfaceState } from '@/components/voice/surface/resolveVoiceSurfaceState';

import { t } from '@/text';

import { resolveVoiceAwaitingSendCaption, resolveVoiceBarCaption, resolveVoiceUnnamedFailure } from './resolveVoicePresenceCaption';
import { VoiceStatusCell } from './VoiceStatusCell';
import { VOICE_TOP_BAR_REASON_MAX_WIDTH } from './voicePresenceAnatomy';
import { VOICE_STATUS_LINE_METRICS, type VoiceStatusLineSize } from './voiceStatusLineMetrics';
export type { VoiceStatusLineSize } from './voiceStatusLineMetrics';

/** Conversation states in which a call is underway; reconnecting keeps the call it is restoring. */
const CLOCKED_STATES: ReadonlySet<VoiceSurfaceState> = new Set<VoiceSurfaceState>([
    'live', 'listening', 'transcribing', 'thinking', 'speaking', 'interrupted', 'reconnecting',
]);

/** A running-call clock is the same fact in a compact status and a glance header. */
export function readVoiceElapsedStartedAt(
    voice: Pick<VoiceAttemptControlProjection, 'live' | 'tone' | 'surfaceState' | 'elapsedStartedAt'>,
): number | null {
    return voice.live && voice.tone !== 'error' && CLOCKED_STATES.has(voice.surfaceState)
        ? voice.elapsedStartedAt
        : null;
}

/** The elapsed clock: `m:ss`, growing to `h:mm:ss` only when a conversation runs that long. */
export function formatVoiceElapsed(totalSeconds: number): string {
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600);
    const ss = seconds.toString().padStart(2, '0');
    return hours > 0 ? `${hours}:${minutes.toString().padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}

/**
 * The status word · its dot cell · the elapsed time (§4.1).
 *
 * The word is the canonical status presenter's; colour only repeats what the word already says
 * (attention amber, failure red). The clock is anchored on the runtime's admitted start fact and
 * ticks in its own leaf, so the second hand never re-renders the container around it.
 */
export const VoiceStatusLine = React.memo(function VoiceStatusLine(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    size: VoiceStatusLineSize;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const metrics = VOICE_STATUS_LINE_METRICS[props.size];
    // The clock says a call is running: only while one is underway, never while it is still
    // opening, blocked or failed (lab ST).
    const startedAt = readVoiceElapsedStartedAt(props.voice);
    const ended = !props.voice.live ? props.voice.ended ?? null : null;
    const endedSeconds = ended && ended.startedAt !== null
        ? Math.max(0, Math.round((ended.endedAt - ended.startedAt) / 1000))
        : null;
    const cell = props.voice.statusCell;
    const wordColor = props.voice.tone === 'error'
        ? theme.colors.state.danger.textForeground
        : cell === 'needs_you'
            ? theme.colors.state.warning.textForeground
            : theme.colors.text.primary;
    const hero = props.size === 'hero';
    const failureReason = props.size === 'pill' && props.voice.tone === 'error' ? resolveVoiceBarCaption(props.voice) : null;
    const nextStep = props.size !== 'pill' ? null
        : props.voice.awaitingSend ? resolveVoiceAwaitingSendCaption(props.voice)
            : props.voice.surfaceState === 'connecting' ? resolveVoiceBarCaption(props.voice) : null;
    const unnamedFailure = hero ? null : resolveVoiceUnnamedFailure(props.voice);
    const pill = props.size === 'pill';
    const word = (
        <Text
            accessibilityLabel={props.voice.statusLabel}
            // A section's hero word wraps whole ("Machine unreachable"); a capsule's stays one line.
            // The island has the height of its caption line for a reason too.
            numberOfLines={hero ? undefined : unnamedFailure && props.size === 'island' ? 2 : 1}
            style={[
                hero ? styles.wordHero : unnamedFailure ? styles.nextStep : pill ? styles.wordPill : styles.word,
                unnamedFailure && pill ? styles.reason : null,
                { fontSize: metrics.fontSize, lineHeight: metrics.lineHeight, color: wordColor },
            ]}
        >
            {unnamedFailure ?? props.voice.statusWord}
        </Text>
    );
    const statusCell = cell ? <VoiceStatusCell kind={cell} size={hero ? 18 : 14} /> : null;
    const clock = hero ? null : startedAt !== null
        ? <VoiceElapsed startedAt={startedAt} fontSize={metrics.fontSize} lineHeight={metrics.lineHeight} />
        // The ended call's length, still: it was measured, it no longer ticks.
        : endedSeconds !== null ? (
            <Text numberOfLines={1} style={[styles.elapsed, { fontSize: metrics.fontSize, lineHeight: metrics.lineHeight }]}>
                {formatVoiceElapsed(endedSeconds)}
            </Text>
        ) : null;
    // The pill has no caption line: the next step a call waits on, or why it failed, rides the status line.
    const beside = unnamedFailure ? nextStep : failureReason ?? nextStep;
    const line = pill ? { gap: metrics.gap, height: metrics.lineHeight } : { gap: metrics.gap };
    return (
        <View testID={props.testID ?? 'voice-status-line'} style={[styles.row, pill ? styles.oneLine : null, line]}>
            {pill ? (
                // With a clock it is laid out from the end: where the strip has little room the word goes, whole, before
                // the clock. The empty first item lets even the last of them wrap away: a text counts as no wider than
                // the line, so beside one pixel a clock that would be cut doesn't fit, and a lone word goes below its least.
                <View style={[styles.row, styles.oneLine, clock ? styles.fromEnd : null, line]}>
                    <View style={{ height: metrics.lineHeight, ...(clock ? { width: 1, marginStart: -metrics.gap } : { marginEnd: -metrics.gap }) }} />
                    {clock ? <>{clock}{statusCell}{word}</> : <>{word}{statusCell}</>}
                </View>
            ) : <>{word}{statusCell}{clock}</>}
            {beside ? (
                // It gives way before the state word.
                <Text numberOfLines={1} style={[styles.nextStep, failureReason ? styles.reason : null, { fontSize: metrics.fontSize, lineHeight: metrics.lineHeight }]}>
                    {beside}
                </Text>
            ) : null}
        </View>
    );
});

/** The ticking leaf. Mounted only while a start fact exists, so a still status line schedules nothing. */
export const VoiceElapsed = React.memo(function VoiceElapsed(props: Readonly<{
    startedAt: number;
    fontSize?: number;
    lineHeight?: number;
}>): React.ReactElement {
    const elapsed = useElapsedTime(props.startedAt);
    return (
        <Text
            numberOfLines={1}
            style={[styles.elapsed, props.fontSize ? { fontSize: props.fontSize, lineHeight: props.lineHeight } : null]}
        >
            {formatVoiceElapsed(elapsed)}
        </Text>
    );
});

/** Below this a shortened state word says nothing ("M…"): it goes, and the mark and the controls carry the state. */
const PILL_WORD_LEAST_WIDTH_PX = 32;

const styles = StyleSheet.create((theme) => ({
    // Shrinks inside a tight capsule, never past the transport.
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        minWidth: 0,
        flexShrink: 1,
    },
    // The title strip's pill: what no longer fits on the line wraps out of sight, whole, last item first.
    oneLine: { flexWrap: 'wrap', overflow: 'hidden' },
    fromEnd: { flexDirection: 'row-reverse' },
    // In a capsule the state word keeps its whole length ("Microph…" says nothing): the caption line beneath, the next
    // step or the target gives way first. Only a pill with nothing left beside the word shortens it, down to a few letters.
    word: {
        ...Typography.default('semiBold'),
        flexShrink: 0,
    },
    wordPill: { ...Typography.default('semiBold'), flexShrink: 1, minWidth: PILL_WORD_LEAST_WIDTH_PX },
    wordHero: {
        ...Typography.default('bold'),
        letterSpacing: -0.17,
        flexShrink: 1,
    },
    nextStep: {
        ...Typography.default(),
        color: theme.colors.text.secondary,
        flexShrink: 1,
        minWidth: 0,
    },
    reason: { maxWidth: VOICE_TOP_BAR_REASON_MAX_WIDTH },
    elapsed: {
        ...Typography.tabular(),
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 0,
    },
}));
