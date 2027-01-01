import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Svg, { Circle, Defs, Path, Pattern, Rect } from 'react-native-svg';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { TestComparison } from './testReading';
import { useNarrowPage } from './useNarrowPage';

const DAY_MS = 86_400_000;
/** Room for the three dates, so that none lies on another when the days are few. */
const START_PX = 96, UNTIL_PX = 150, RESULT_PX = 96;
const HEIGHT = 62;

/** The days of a test: who came on each, whose time is over, and the two dates ahead. */
export const TestDays = React.memo(function TestDays({ cohorts, startedAtMs, newVisitorsUntilMs, resultOnMs, endsAtMs, day }: Readonly<{
    cohorts: TestComparison['cohorts'];
    startedAtMs: number;
    newVisitorsUntilMs: number | null;
    resultOnMs: number | null;
    /** The day the whole experiment ends, when this test is one of its rounds. */
    endsAtMs?: number;
    day: (atMs: number) => string;
}>) {
    const { theme } = useUnistyles();
    const phone = useNarrowPage();
    const whole = endsAtMs === undefined ? null : t('visitorVersions.wholeEnds', { end: day(endsAtMs) });
    const stripes = React.useId();
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const came = cohorts.map((cohort) => ({ assigned: cohort.versions.reduce((sum, version) => sum + version.assigned, 0),
        waiting: cohort.versions.some((version) => version.waiting > 0), known: cohort.evidence === 'known' }));
    const enrol = Math.max(came.length, newVisitorsUntilMs === null ? 0 : Math.max(1, Math.round((newVisitorsUntilMs - startedAtMs) / DAY_MS)));
    const after = newVisitorsUntilMs === null || resultOnMs === null ? 0 : Math.max(0, Math.round((resultOnMs - newVisitorsUntilMs) / DAY_MS));
    const count = Math.max(1, enrol + after);
    const gap = Math.min(4, width / count * 0.2);
    const room = (width - gap * (count - 1)) / count;
    const bar = Math.min(28, room);
    // With a result date the days reach it, however few they are.
    const cell = resultOnMs === null ? bar : room;
    const x = (index: number) => index * (cell + gap);
    const most = Math.max(1, ...came.map((entry) => entry.assigned));
    const flagAt = newVisitorsUntilMs === null ? null : x(enrol) - gap / 2;
    const ink = theme.colors.text.primary;
    return (
        <View testID="visitor-test.days" onLayout={onLayout} accessible accessibilityLabel={[day(startedAtMs),
            newVisitorsUntilMs === null ? null : `${t('visitorVersions.newUntilHere')} ${day(newVisitorsUntilMs)}`,
            resultOnMs === null ? null : `${t('visitorVersions.theResult')} ${day(resultOnMs)}`, whole].filter(Boolean).join(', ')}>
            {width === 0 ? <View style={styles.space} /> : (
                <Svg width={width} height={HEIGHT}>
                    <Defs><Pattern id={stripes} width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                        <Rect width={2} height={5} fill={ink} />
                    </Pattern></Defs>
                    {Array.from({ length: enrol }, (_, index) => {
                        const entry = came[index];
                        if (!entry || !entry.known || entry.assigned === 0) return <Rect key={index} x={x(index)} y={HEIGHT - 5} width={cell} height={5} rx={2.5} fill={theme.colors.border.default} />;
                        const height = Math.max(5, entry.assigned / most * (HEIGHT - 6));
                        return <Rect key={index} x={x(index) + (cell - bar) / 2} y={HEIGHT - height} width={bar} height={height} rx={2} fill={entry.waiting ? `url(#${stripes})` : ink} />;
                    })}
                    {Array.from({ length: after }, (_, index) => <Circle key={index} cx={x(enrol + index) + cell / 2} cy={HEIGHT - 3} r={Math.min(2.2, bar / 3)} fill="none" stroke={theme.colors.border.default} strokeWidth={1.4} />)}
                    {flagAt === null ? null : <Path d={`M${flagAt} ${HEIGHT}V6l13 5-13 5`} stroke={ink} strokeWidth={1.2} fill={ink} fillOpacity={0.9} />}
                </Svg>
            )}
            <View style={styles.dates}>
                <Text variant="body" emphasis="medium" style={styles.date}>{day(startedAtMs)}</Text>
                {flagAt === null || width === 0 ? null : (
                    <View style={[styles.until, { right: Math.max(resultOnMs === null ? 0 : RESULT_PX, Math.min(width - START_PX - UNTIL_PX, width - flagAt)) }]}>
                        <Text variant="body" emphasis="medium" style={styles.date}>{day(newVisitorsUntilMs!)}</Text>
                        <Text variant="meta" style={styles.words}>{t(phone ? 'visitorVersions.newAfterPhone' : 'visitorVersions.newUntilHere')}</Text>
                    </View>
                )}
                {resultOnMs === null ? null : (
                    <View style={styles.result}>
                        <Text variant="body" emphasis="medium" style={styles.date}>{day(resultOnMs)}</Text>
                        <Text variant="meta" style={styles.words}>{t('visitorVersions.theResult')}</Text>
                    </View>
                )}
            </View>
            {whole === null ? null : <Text variant="meta" style={[styles.words, styles.whole]}>{whole}</Text>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    space: { height: HEIGHT },
    dates: { flexDirection: 'row', justifyContent: 'space-between', marginTop: theme.space.s8, minHeight: 38 },
    until: { position: 'absolute', alignItems: 'flex-end' },
    whole: { marginTop: theme.space.s8, textAlign: 'right' },
    result: { alignItems: 'flex-end' },
    date: { color: theme.colors.text.primary },
    words: { color: theme.colors.text.secondary },
}));
