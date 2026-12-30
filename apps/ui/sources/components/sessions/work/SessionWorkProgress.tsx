import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, PieceMark, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

import { groupWorkForBoard } from './workBoardEntries';
import type { WorkProjection } from './workProjection';

/** What a block on a helper's row can say, in the order the legend names it. A piece that can start hasn't begun. */
const LEGEND: ReadonlyArray<readonly [state: PieceGroup, word: 'done' | 'begun' | 'notBegun' | 'needsYou' | 'toReview' | 'failed' | 'canceled']> = [
    ['done', 'done'], ['working', 'begun'], ['waiting', 'notBegun'], ['needs_you', 'needsYou'],
    ['ready_for_review', 'toReview'], ['failed', 'failed'], ['canceled', 'canceled'],
];

/** One look for every piece that hasn't begun, and one for every begun piece: that its helper was stopped, the row says. */
export const readBlockState = (group: PieceGroup): PieceGroup => group === 'can_start' ? 'waiting' : group === 'stopped' ? 'working' : group;

/**
 * Over the crew: how far the job is, what a block on a helper's row means, and what the job used so far. Without saved
 * pieces it says how many are at work.
 */
export const SessionWorkProgress = React.memo(function SessionWorkProgress(props: Readonly<{
    projection: WorkProjection;
    /** Only a Crew is counted without pieces: another list counts its agents by state. */
    crew: boolean;
    /** The helpers whose rows stand below; every helper's where it is null. */
    rowKeys: ReadonlySet<string> | null;
    used?: React.ReactNode;
}>) {
    const { pieces, piecesByWorkerKey } = props.projection;
    const theme = useWorkTheme();
    const working = React.useMemo(() => groupWorkForBoard(props.projection, 'agents').filter(({ group }) => group === 'working').length, [props.projection]);
    if (pieces.length < 2) return working === 0 || !props.crew ? null
        : <Text testID="session-work-progress" variant="title" emphasis="semiBold" style={styles.few}>{t('stepIn.progress.atWork', { count: working })}</Text>;
    const done = String(pieces.filter(({ group }) => group === 'done').length);
    const words = t('stepIn.progress.of', { total: String(pieces.length) });
    // A single piece is its helper's row itself, so blocks begin at two.
    const states = new Set([...piecesByWorkerKey].filter(([key, own]) => own.length > 1 && (props.rowKeys?.has(key) ?? true)).flatMap(([, own]) => own).map(({ group }) => readBlockState(group)));
    return (
        <View testID="session-work-progress" style={styles.progress}>
            <View style={styles.head}>
                <View style={styles.count} accessible accessibilityLabel={`${done} ${words.replace('\n', ' ')}`}>
                    <Text variant="display" emphasis="semiBold" style={styles.figure}>{done}</Text>
                    <Text variant="label" style={styles.words}>{words}</Text>
                </View>
                {props.used}
            </View>
            {states.size === 0 ? null : <View testID="session-work-progress-legend" style={styles.legend}>
                <Text variant="meta" style={[styles.quiet, styles.whole]}>{t('stepIn.progress.oneBlock')}</Text>
                {LEGEND.map(([state, word]) => states.has(state) ? <View key={state} style={styles.entry}>
                    <PieceMark state={state} size={12} theme={theme} />
                    <Text variant="meta" style={styles.quiet}>{t(`stepIn.progress.${word}`)}</Text>
                </View> : null)}
            </View>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    progress: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx, paddingVertical: theme.space.s8 },
    few: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx, fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    count: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    figure: { fontSize: 40, lineHeight: 44, letterSpacing: -1.6, fontVariant: ['tabular-nums'] },
    words: { flexShrink: 1, fontWeight: '400', lineHeight: 18, color: theme.colors.text.secondary },
    legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 13, rowGap: theme.space.s4, marginTop: theme.space.s10 },
    whole: { width: '100%' },
    entry: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
}));
