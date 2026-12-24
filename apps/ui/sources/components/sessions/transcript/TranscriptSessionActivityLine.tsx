import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionElapsedClock } from '@/components/sessions/companion/summary/SessionSummaryStatusLine';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionAwareness } from '@/sync/domains/session/awareness/useSessionAwareness';
import { presentSessionAwarenessV1 } from '@/utils/sessions/sessionUtils';
import { resolveTranscriptRhythmLayout, resolveTranscriptRunPitchPx } from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';

/**
 * While a hidden-tools turn runs, the one live line that says what the agent is doing (60s4, lab `b-activity`).
 * It exists only while the work-state owner says work is running: a settled turn is the collapsed
 * "Tool calls · N" group, and offline/unknown/needs-you states belong to the composer status row and the
 * request cards, so this line never repeats them.
 *
 * It is quiet transcript furniture, not a heading: the spinner, the awareness owner's words in secondary ink
 * and the turn's elapsed time in tabular figures, announced politely as a status.
 */
const RUNNING_STATES: ReadonlySet<ReturnType<typeof presentSessionAwarenessV1>['state']> = new Set(['thinking', 'background_active']);

/** Compact activity, subscribed below the frozen shell through the shared awareness owner. */
export const TranscriptSessionActivityLine = React.memo(function TranscriptSessionActivityLine(props: Readonly<{
    sessionId: string;
    serverId: string;
}>) {
    const { session, awareness, turnStartedAtMs } = useSessionAwareness(props.sessionId, props.serverId);
    const columnStyle = useLayoutMaxWidthStyle();
    if (!session || !awareness) return null;
    const status = presentSessionAwarenessV1({ ...awareness, viewer: session.viewer });
    if (!RUNNING_STATES.has(status.state)) return null;
    return (
        <View style={stylesheet.frame}>
            <View style={[stylesheet.column, columnStyle]}>
                <TranscriptActivityLineRow
                    testID="transcript-session-activity"
                    words={status.statusText}
                    sinceMs={turnStartedAtMs}
                    animate={awareness.freshness === 'live'}
                />
            </View>
        </View>
    );
});

/**
 * The live line itself: a spinner, what is happening in words, and how long it has run. The Session's line above
 * says what the agent is doing; a Tool calls group whose calls show no rows names its call in flight with the same
 * line (`toolCallsGroupRunLine.ts`, #996).
 */
export const TranscriptActivityLineRow = React.memo(function TranscriptActivityLineRow(props: Readonly<{
    testID: string;
    words: string;
    sinceMs: number | null;
    animate: boolean;
}>) {
    const { theme } = useUnistyles();
    return (
        <View
            testID={props.testID}
            style={stylesheet.row}
            accessibilityRole="text"
            accessibilityLiveRegion="polite"
            aria-live="polite"
        >
            <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.tertiary} animationEnabled={props.animate} />
            <Text testID={`${props.testID}-status`} style={stylesheet.words} numberOfLines={1}>
                {props.words}
            </Text>
            {props.sinceMs !== null ? (
                <>
                    <Text style={stylesheet.separator} aria-hidden>·</Text>
                    <SessionElapsedClock sinceMs={props.sinceMs} testID={`${props.testID}-timer`} style={stylesheet.timer} />
                </>
            ) : null}
        </View>
    );
});

const stylesheet = StyleSheet.create((theme, rt) => ({
    // The transcript's text column, like the other rows under the last message.
    frame: { flexDirection: 'row', justifyContent: 'center' },
    column: { flexGrow: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: theme.space.s16 },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        // A run row: the transcript's run pitch (`messageActionNeighbourGap.ts`).
        minHeight: resolveTranscriptRunPitchPx(resolveTranscriptRhythmLayout(rt.breakpoint)),
    },
    words: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    separator: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
    },
    // Tabular figures: the clock ticks without moving the words before it.
    timer: {
        ...Typography.default(),
        ...Typography.tabular(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
    },
}));
