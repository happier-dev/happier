import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Svg, { Circle, ClipPath, Defs, Rect } from 'react-native-svg';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { measureFigure, measureOf, measureSuffix, uncountedWords, type DeploymentTestReading } from './testReading';

const COLUMNS = 20;
const ROWS = 5;

/** A hundred visitors, and those of them who did it. */
const Hundred = React.memo(function Hundred({ value, widthPx, winner }: Readonly<{ value: number; widthPx: number; winner: boolean }>) {
    const { theme } = useUnistyles();
    const clip = React.useId();
    const cell = Math.min(widthPx / COLUMNS, 18);
    const radius = cell * 0.37;
    const reached = Math.max(0, Math.min(100, value * 100));
    const ink = winner ? theme.colors.state.success.foreground : theme.colors.text.primary;
    const whole = Math.floor(reached);
    const part = reached - whole;
    const place = (index: number) => ({ cx: index % COLUMNS * cell + cell / 2, cy: Math.floor(index / COLUMNS) * cell + cell / 2 });
    return (
        <Svg width={cell * COLUMNS} height={cell * ROWS} aria-hidden>
            {Array.from({ length: COLUMNS * ROWS }, (_, index) => <Circle key={index} {...place(index)} r={radius} fill={index < whole ? ink : theme.colors.border.divider} />)}
            {part < 0.08 ? null : <>
                <Defs><ClipPath id={clip}><Rect x={place(whole).cx - radius} y={place(whole).cy - radius} width={radius * 2 * part} height={radius * 2} /></ClipPath></Defs>
                <Circle {...place(whole)} r={radius} fill={ink} clipPath={`url(#${clip})`} />
            </>}
        </Svg>
    );
});

/** The main number of one version, and what it stands on. */
export const VersionFigure = React.memo(function VersionFigure({ reading, versionId, widthPx, size, winner, close, over }: Readonly<{
    reading: DeploymentTestReading;
    versionId: string;
    widthPx: number;
    /** Large for what the answer is about, even where it is about none of them. */
    size: 'large' | 'even' | 'normal';
    winner: boolean;
    /** Not to be told apart from today's version. */
    close: boolean;
    /** The last visitor's time has passed. */
    over: boolean;
}>) {
    const { comparison } = reading;
    const goal = comparison.goals.find((candidate) => candidate.purpose === 'main');
    const measured = goal?.versions.find((version) => version.version === versionId);
    if (!goal || !measured) return null;
    const { kind } = measureOf(reading, goal.id);
    const { value, range, n } = measured;
    const runs = !over;
    const tight = widthPx < 132;
    const uncounted = uncountedWords(reading, goal, [versionId]);
    if (value === null) return <Text variant="body" style={styles.words}>{uncounted ?? t(over ? 'visitorVersions.nothingCame' : 'visitorVersions.noNumbersYet')}</Text>;
    const figure = measureFigure(kind, goal.unit, value);
    const low = range ? measureFigure(kind, goal.unit, range.lower) : null;
    const high = range ? measureFigure(kind, goal.unit, range.upper) : null;
    const people = formatWithCachedNumberFormatter(n);
    const basis = uncounted ?? (runs
        ? low === null ? t('visitorVersions.people', { people }) : t('visitorVersions.rangePeople', { low, high: high!, people })
        : kind === 'rate' && low !== null ? t('visitorVersions.countRange', { count: formatWithCachedNumberFormatter(Math.round(value * n)), people, low, high: high! })
            : low !== null ? t('visitorVersions.fromRange', { people, low, high: high! }) : t('visitorVersions.people', { people }));
    const suffix = measureSuffix(kind, runs);
    const large = size === 'large' && !tight;
    return (
        <View testID={`visitor-test.figure.${versionId}`} accessible accessibilityLabel={[figure, suffix, basis].filter(Boolean).join('. ')} style={styles.root}>
            <View style={tight ? styles.stacked : styles.line}>
                <Text style={[large ? styles.large : tight ? styles.small : size === 'even' ? styles.even : styles.normal, winner ? styles.winner : null]} disableUiFontScaling>{figure}</Text>
                {suffix ? <Text variant={tight ? 'meta' : 'body'} style={styles.words}>{suffix}</Text> : null}
            </View>
            {!runs && kind === 'rate' ? <Hundred value={value} widthPx={widthPx} winner={winner} /> : null}
            {uncounted ? <Text variant={tight ? 'meta' : 'body'} style={[styles.words, tight ? styles.centered : null]}>{uncounted}</Text>
                : close && !large ? <Text variant="body" style={[styles.words, tight ? styles.centered : null]}>{t('visitorVersions.resClose')}</Text>
                : tight ? null : <Text variant="body" style={styles.words}>{basis}</Text>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s8, marginTop: theme.space.s8 },
    line: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: theme.space.s6 },
    stacked: { alignItems: 'center' },
    centered: { textAlign: 'center' },
    large: { ...Typography.default('semiBold'), fontSize: 40, lineHeight: 46, letterSpacing: -1, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    normal: { ...Typography.default('semiBold'), fontSize: 27, lineHeight: 33, letterSpacing: -0.5, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    even: { ...Typography.default('semiBold'), fontSize: 30, lineHeight: 38, letterSpacing: -0.9, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    small: { ...Typography.default('semiBold'), fontSize: 20, lineHeight: 26, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    winner: { color: theme.colors.state.success.foreground },
    words: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
