import * as React from 'react';
import { View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveThemeColor } from '@/theme/parseThemeColor';

/** Dark happened, grey goes on, dots stand still, hatched is made again. */
export type WorkTimeLineSegment = Readonly<{ kind: 'done' | 'goes_on' | 'still'; from: number; to: number }>;
export type WorkTimeLine = Readonly<{ key: string; title: string; agentId: string | null; segments: readonly WorkTimeLineSegment[];
    /** The choice changes nothing for it. */
    apart?: boolean }>;
/** A moment under the lines, placed at `at` (0 to 1 across the picture). */
export type WorkTimeMark = Readonly<{ key: string; at: number; label: string; current?: boolean }>;

const DOTS = 28;
/** Work that goes on past the picture fades at its end. */
const FADES_FROM = 0.765;

/** Work as lines through time. Positions are shares of the width, so the picture claims an order and never a scale. */
export const WorkTimeLines = React.memo(function WorkTimeLines({ lines, marks, accessibilityLabel }: Readonly<{
    lines: readonly WorkTimeLine[];
    marks: readonly WorkTimeMark[];
    /** What the picture says, in words. */
    accessibilityLabel: string;
}>) {
    const { theme } = useUnistyles();
    const goesOn = resolveThemeColor(theme.colors.text.tertiary), going = goesOn.string(), ended = goesOn.alpha(0).string();
    return <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel} style={styles.picture}>
        <View style={styles.names}>
            {lines.map(line => <View key={line.key} style={styles.name}>
                {line.agentId ? <AgentIcon agentId={line.agentId} size={13} color={theme.colors.text.secondary} /> : null}
                <Text numberOfLines={1} style={styles.nameText}>{line.title}</Text>
            </View>)}
        </View>
        <View style={styles.tracks}>
            {lines.map(line => <View key={line.key} style={styles.track}>
                {line.segments.map(segment => <View key={`${segment.kind}:${segment.from}`} style={[styles.segment,
                    { left: `${segment.from * 100}%`, width: `${(segment.to - segment.from) * 100}%` },
                    segment.kind === 'done' ? styles.done : segment.kind === 'still' ? styles.still : null,
                ]}>
                    {segment.kind === 'goes_on' ? <LinearGradient style={GOES_ON} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
                        colors={[going, going, ended]}
                        locations={[0, segment.to < 1 ? 1 : Math.max(0, (FADES_FROM - segment.from) / (1 - segment.from)), 1]} /> : null}
                    {segment.kind === 'still' ? Array.from({ length: Math.max(3, Math.round(DOTS * (segment.to - segment.from))) }, (_, dot) =>
                        <View key={dot} style={styles.dot} />) : null}
                </View>)}
            </View>)}
            {marks.map(mark => <View key={mark.key} pointerEvents="none" style={[styles.mark, { left: `${mark.at * 100}%` }, mark.current ? styles.markNow : null]} />)}
            <View style={styles.markLabels}>
                {marks.map(mark => <View key={mark.key} style={[styles.markLabelSlot, { left: `${mark.at * 100}%` }]}>
                    <Text numberOfLines={1} style={[styles.markLabel, mark.current ? styles.markLabelNow : null]}>{mark.label}</Text>
                </View>)}
            </View>
        </View>
    </View>;
});

const ROW = 16;
const GOES_ON = { flex: 1, borderRadius: 3, opacity: 0.6 } as const;

const styles = StyleSheet.create(theme => ({
    picture: { flexDirection: 'row', width: '100%', marginTop: theme.space.s8 },
    names: { width: 82, gap: 0 },
    name: { height: ROW, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingRight: theme.space.s6 },
    nameText: { ...Typography.variant('micro'), color: theme.colors.text.secondary, flexShrink: 1 },
    tracks: { flex: 1, minWidth: 0 },
    track: { height: ROW },
    segment: { position: 'absolute', top: 5, height: 6, borderRadius: 3 },
    done: { backgroundColor: theme.colors.text.primary },
    still: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
    dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: theme.colors.text.tertiary },
    mark: { position: 'absolute', top: 0, bottom: 18, width: 1, backgroundColor: theme.colors.border.default },
    markNow: { backgroundColor: theme.colors.text.primary },
    markLabels: { height: 18, marginTop: 2 },
    markLabelSlot: { position: 'absolute', top: 0, width: 100, marginLeft: -50, alignItems: 'center' },
    markLabel: { ...Typography.variant('micro'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    markLabelNow: { ...Typography.variant('micro', 'semiBold'), color: theme.colors.text.primary },
}));
