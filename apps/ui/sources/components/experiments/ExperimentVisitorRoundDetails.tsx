import * as React from 'react';
import { View } from 'react-native';
import Svg, { Line } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { VersionPicture } from '@/components/projects/deployments/versions/VersionPicture';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { ExperimentVisitorRound, ExperimentVisitorShown } from './experimentVisitorView';

const number = (value: number) => formatWithCachedNumberFormatter(value);

/** One round: the best so far above, the new ones below it, each with its part of the visitors and, once it was read, what they did. */
export function ExperimentVisitorRoundPictures(props: Readonly<{ round: ExperimentVisitorRound }>) {
    const { best, shown } = props.round;
    if (shown.length === 0) return null;
    return (
        <View testID="experiment-visitor-round" style={styles.board}>
            {best ? <View style={styles.best}><Shown version={best} name={t('experimentVisitors.round.best')} /></View> : null}
            <View style={styles.row}>{shown.map((version) => <View key={version.id} style={styles.one}><Shown version={version} name={version.name} below /></View>)}</View>
        </View>
    );
}

/** `below`: in half the width the number has a line of its own, so the numbers of two versions stand side by side. */
function Shown(props: Readonly<{ version: ExperimentVisitorShown; name: string; below?: boolean }>) {
    const { version, name, below } = props;
    const { percent, reading } = version;
    return (
        <View style={styles.shown}>
            <VersionPicture version={version} page />
            <View>
                <Text variant="body" style={styles.words}>{name}{reading ? <Text variant="body" emphasis="semiBold" style={styles.strong}>{`${below ? '\n' : ' '}${reading.value}`}</Text> : null}</Text>
                {reading?.visitors === undefined && percent === undefined ? null : <Text variant="meta" style={styles.words}>{reading?.visitors !== undefined ? t('experimentVisitors.round.visitors', { count: reading.visitors, visitors: number(reading.visitors) })
                    : percent === 50 ? t('experimentVisitors.round.half') : percent === 25 ? t('experimentVisitors.round.quarter') : t('experimentVisitors.round.share', { share: number(percent!) })}</Text>}
            </View>
        </View>
    );
}

/** How many ideas there were before a visitor saw one, and why the others dropped out. */
export function ExperimentVisitorHow(props: Readonly<{ round: ExperimentVisitorRound }>) {
    const { made, working, shown, ready, dropped, ideas } = props.round;
    const { theme } = useUnistyles();
    const counted = made !== undefined && working !== undefined;
    if (!counted && !ideas?.length) return null;
    return (
        <View style={styles.how}>
            <Text variant="body" emphasis="medium" style={styles.quiet} accessibilityRole="header">{t(ready === undefined ? 'experimentVisitors.round.howTitle' : 'experimentVisitors.round.thisRound')}</Text>
            {ideas && ideas.length > 0 ? (
                <View style={styles.ideas} aria-hidden>
                    {ideas.map((idea) => (
                        <View key={idea.id} style={[styles.idea, idea.fate === 'shown' ? styles.toVisitors : null]}>
                            <View style={idea.fate === 'lost' ? styles.lost : idea.fate === 'broken' ? styles.broken : null}><VersionPicture version={idea} page /></View>
                            {idea.fate === 'broken' ? <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 74" preserveAspectRatio="none"><Line x1={0} y1={74} x2={100} y2={0} stroke={theme.colors.text.secondary} strokeWidth={2} /></Svg> : null}
                        </View>
                    ))}
                </View>
            ) : null}
            {!counted ? null : <><Text variant="body" emphasis="medium">{t('experimentVisitors.round.funnel', { made: number(made), work: number(working), shown: number(ready ?? shown.length) })}</Text>
            <Text variant="body" style={styles.quiet}>{ready !== undefined ? `${t('experimentVisitors.now.comparing')}.` : [dropped && dropped.length > 0 ? t('experimentVisitors.round.dropped', { reasons: dropped.join(', ') }) : null, t('experimentVisitors.round.compared')].filter(Boolean).join(' ')}</Text></>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    board: { gap: theme.space.s14, padding: theme.space.s14, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    best: { width: '60%', alignSelf: 'center' },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s10 },
    one: { flexGrow: 1, flexBasis: 130, minWidth: 0 },
    shown: { gap: theme.space.s8 },
    words: { textAlign: 'center', color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    strong: { color: theme.colors.text.primary },
    how: { gap: theme.space.s4 },
    ideas: { flexDirection: 'row', flexWrap: 'wrap', marginVertical: theme.space.s4 },
    /** Six in a row, as many as a round's first line holds. */
    idea: { width: '16.66%', padding: 1, borderWidth: 2, borderColor: 'transparent', borderRadius: theme.borderRadius.sm + 3, overflow: 'hidden' },
    toVisitors: { borderColor: theme.colors.text.primary },
    lost: { opacity: 0.5 },
    broken: { opacity: 0.3 },
    quiet: { color: theme.colors.text.secondary },
}));
