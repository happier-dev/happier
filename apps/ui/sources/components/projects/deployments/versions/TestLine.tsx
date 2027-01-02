import * as React from 'react';
import { View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Svg, { Line, Path, Rect } from 'react-native-svg';

import { resolveRateCeiling } from '@/components/machines/vitals/machineVitalsPresentation';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { measureFigure, type TestComparison, type TestMeasure, type TestSeries } from './testReading';
import { versionLetter } from './versionWords';

const DAY_MS = 86_400_000;
const WEEK = 7;
/** Before this many days a line only shows chance. */
export const FIRST_LINE_DAY = 3;
const LEFT = 34;
const TOP = 10;
const BOTTOM = 28;
const LABEL_PX = 20;
const READOUT_PX = 172;

type Point = Readonly<{ x: number; y: number }>;
const path = (points: readonly Point[]) => points.map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/** Splits a line where a day has no number, so nothing is drawn over a gap. */
function runs<T>(values: readonly (T | null)[]): readonly (readonly T[])[] {
    const found: T[][] = [[]];
    for (const value of values) {
        if (value !== null) found.at(-1)!.push(value);
        else if (found.at(-1)!.length > 0) found.push([]);
    }
    return found.filter((run) => run.length > 0);
}

/** The ends of the lines, moved apart so every version can be read. */
function apart(ends: readonly Readonly<{ id: string; y: number }>[], room: number, floor: number): ReadonlyMap<string, number> {
    const placed = [...ends].sort((a, b) => a.y - b.y).map((end) => ({ ...end }));
    for (let index = 1; index < placed.length; index += 1) placed[index]!.y = Math.max(placed[index]!.y, placed[index - 1]!.y + room);
    const over = placed.length === 0 ? 0 : Math.max(0, placed.at(-1)!.y - floor);
    return new Map(placed.map(({ id, y }) => [id, y - over]));
}

/** One number of every version, by the day its visitors were given their page, with how far off it can be. */
export const TestLine = React.memo(function TestLine({ series, cohorts, choices, kind, unit, days, focusId, title, day, spokenDay, replaced = false }: Readonly<{
    series: TestSeries;
    cohorts: TestComparison['cohorts'];
    choices: readonly DeploymentVersionChoiceView[];
    kind: TestMeasure['kind'];
    unit: string;
    /** How many days new visitors come in. */
    days: number;
    /** Stands out beside today's version, once the test is over. */
    focusId: string | null;
    title: string;
    day: (atMs: number) => string;
    spokenDay: (atMs: number) => string;
    replaced?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(0);
    const [at, setAt] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const scale = Math.max(1, Math.min(1.36, width / 660));
    const height = width < 520 ? 212 : Math.round(Math.min(364, width * 236 / 660));
    const right = width < 520 ? 64 : 104;
    const start = series[0]?.at ?? 0;
    const count = Math.max(days, series.length, 2);
    const shown = series.slice(FIRST_LINE_DAY - 1);
    const known = new Map(cohorts.map((cohort) => [cohort.at, cohort.evidence === 'known']));
    const waiting = cohorts.filter((cohort) => cohort.versions.some((version) => version.waiting > 0)).map((cohort) => cohort.at);
    const of = (entry: TestSeries[number], id: string) => known.get(entry.at) === false ? null : entry.versions.find((version) => version.version === id) ?? null;
    const index = (atMs: number) => Math.round((atMs - start) / DAY_MS);
    const tops = shown.flatMap((entry) => entry.versions.map((version) => version.range?.upper ?? version.value ?? 0));
    const percent = kind === 'rate' ? 100 : 1;
    const peak = Math.max(0, ...tops) * percent;
    const ceiling = peak > 0 ? Math.min(kind === 'rate' ? 100 : Infinity, Math.max(peak * 1.05, resolveRateCeiling(peak) / 2.5)) : 1;
    const step = resolveRateCeiling(ceiling / 5);
    const top = Math.ceil(ceiling / step - 1e-9) * step;
    const x = (place: number) => LEFT + place * (width - LEFT - right) / (count - 1);
    const y = (value: number) => TOP + (top - Math.min(top, value * percent)) * (height - TOP - BOTTOM) / top;
    const figure = (value: number) => measureFigure(kind, unit, value);
    const name = (choice: DeploymentVersionChoiceView, place: number) => choice.original ? t(replaced ? 'visitorVersions.before' : 'visitorVersions.today') : versionLetter(place);
    const ink = (choice: DeploymentVersionChoiceView) => choice.id === focusId ? theme.colors.text.primary : theme.colors.text.secondary;
    const originalId = choices.find((choice) => choice.original)?.id ?? null;
    const banded = [originalId, focusId].filter((id, place, all): id is string => id !== null && all.indexOf(id) === place);
    const last = shown.at(-1);
    const lastX = last ? x(index(last.at)) : 0;
    const ends = apart(choices.flatMap((choice) => {
        const value = last ? of(last, choice.id)?.value ?? null : null;
        return value === null ? [] : [{ id: choice.id, y: y(value) }];
    }), LABEL_PX * Math.min(scale, 1.15), height - BOTTOM);
    const weeks = Array.from({ length: Math.floor((count - 1) / WEEK) + 1 }, (_, week) => week * WEEK);
    // The last day of new visitors closes the axis; a week mark right before it gives way.
    if (count - 1 - weeks.at(-1)! < (width < 520 ? WEEK : 3)) weeks[weeks.length - 1] = count - 1; else weeks.push(count - 1);
    if (weeks[0] !== 0) weeks.unshift(0);
    const every = width < 520 && weeks.length > 4 ? 2 : 1;
    const marks = weeks.filter((_, place) => place === weeks.length - 1 || (place % every === 0 && (every === 1 || place < weeks.length - 2)));
    const gaps = runs(series.map((entry) => known.get(entry.at) === false ? index(entry.at) : null));
    const point = React.useCallback((locationX: number) => {
        if (width === 0 || shown.length === 0) return;
        const place = Math.round((locationX - LEFT) / (width - LEFT - right) * (count - 1));
        setAt(Math.max(index(shown[0]!.at), Math.min(index(shown.at(-1)!.at), place)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [count, right, series, width]);
    const touch = React.useCallback((event: GestureResponderEvent) => point(event.nativeEvent.locationX), [point]);
    const read = at === null ? undefined : shown.find((entry) => index(entry.at) === at);
    const spoken = last ? choices.map((choice, place) => { const value = of(last, choice.id)?.value ?? null; return value === null ? null : `${name(choice, place)} ${figure(value)}`; }).filter(Boolean).join(', ') : '';
    const font = { fontSize: Math.round(11 * scale), lineHeight: Math.round(15 * scale) };
    const endFont = { fontSize: Math.round(12 * scale), lineHeight: LABEL_PX };
    return (
        <View testID="visitor-test.line" onLayout={onLayout} style={{ height }} accessible role="img" accessibilityLabel={`${title}. ${spoken}`}
            onPointerMove={(event) => point(event.nativeEvent.offsetX)} onPointerLeave={() => setAt(null)}
            onStartShouldSetResponder={() => true} onResponderGrant={touch} onResponderMove={touch} onResponderRelease={() => setAt(null)} onResponderTerminate={() => setAt(null)}>
            {width === 0 ? null : (
                <View style={StyleSheet.absoluteFill} pointerEvents="none">
                    <Svg width={width} height={height} aria-hidden>
                        {Array.from({ length: Math.round(top / step) + 1 }, (_, line) => line * step / percent).map((value) => (
                            <Line key={value} x1={LEFT} x2={width - right} y1={y(value)} y2={y(value)} stroke={theme.colors.border.divider} strokeWidth={1} />
                        ))}
                        {waiting.length === 0 || !last ? null : <Rect x={x(Math.max(FIRST_LINE_DAY - 1, index(waiting[0]!)))} y={TOP} width={Math.max(0, lastX - x(Math.max(FIRST_LINE_DAY - 1, index(waiting[0]!))))} height={height - TOP - BOTTOM} fill={theme.colors.surface.inset} />}
                        {gaps.map((gap) => <Rect key={gap[0]} x={x(gap[0]!)} y={TOP} width={Math.max(2, x(gap.at(-1)!) - x(gap[0]!))} height={height - TOP - BOTTOM} fill={theme.colors.surface.inset} />)}
                        {banded.map((id) => runs(shown.map((entry) => { const range = of(entry, id)?.range; return range ? { x: x(index(entry.at)), low: y(range.lower), high: y(range.upper) } : null; })).map((run) => (
                            <Path key={`${id}:${run[0]!.x}`} fill={theme.colors.text.primary} fillOpacity={id === focusId ? 0.1 : 0.06}
                                d={`${path(run.map((entry) => ({ x: entry.x, y: entry.high })))}${path([...run].reverse().map((entry) => ({ x: entry.x, y: entry.low }))).replace('M', 'L')}Z`} />
                        )))}
                        {[...choices].sort((a, b) => Number(a.id === focusId) - Number(b.id === focusId)).map((choice) => runs(shown.map((entry) => { const value = of(entry, choice.id)?.value ?? null; return value === null ? null : { x: x(index(entry.at)), y: y(value) }; })).map((run) => (
                            <Path key={`${choice.id}:${run[0]!.x}`} d={path(run)} fill="none" stroke={ink(choice)} strokeLinejoin="round" strokeLinecap="round"
                                strokeWidth={choice.id === focusId ? 3 : choice.original ? 2.25 : 1.75} {...(choice.original ? { strokeDasharray: '7 6' } : {})} />
                        )))}
                        {read ? <Line x1={x(at!)} x2={x(at!)} y1={TOP} y2={height - BOTTOM} stroke={theme.colors.text.tertiary} strokeWidth={1} /> : null}
                    </Svg>
                    {Array.from({ length: Math.round(top / step) + 1 }, (_, line) => line * step).map((value) => (
                        <Text key={value} style={[styles.scale, font, { top: y(value / percent) - font.lineHeight / 2 }]} disableUiFontScaling>{kind === 'rate' || kind === 'amount' ? String(Number(value.toFixed(2))) : figure(value)}</Text>
                    ))}
                    {marks.map((mark, place) => (
                        <Text key={mark} numberOfLines={1} disableUiFontScaling style={[styles.day, font, place === 0 ? { left: LEFT } : place === marks.length - 1 ? { right, textAlign: 'right' } : { left: x(mark) - 50, width: 100, textAlign: 'center' }]}>
                            {day(start + mark * DAY_MS)}
                        </Text>
                    ))}
                    {waiting.length > 0 && last ? <Text style={[styles.note, font, lastX + 180 < width - right ? { left: lastX + 12 } : { right: right + 8 }]} numberOfLines={1} disableUiFontScaling>{t('visitorVersions.timeNotOver')}</Text> : null}
                    {gaps.map((gap) => <Text key={gap[0]} style={[styles.note, font, { left: (x(gap[0]!) + x(gap.at(-1)!)) / 2 - 80, width: 160, textAlign: 'center' }]} numberOfLines={1} disableUiFontScaling>{t('visitorVersions.nothingCame')}</Text>)}
                    {last ? choices.map((choice, place) => {
                        const value = of(last, choice.id)?.value ?? null, end = ends.get(choice.id);
                        return value === null || end === undefined ? null : (
                            <Text key={choice.id} style={[styles.end, endFont, { left: lastX + 12, top: end - LABEL_PX / 2, color: ink(choice) }]} numberOfLines={1} disableUiFontScaling>
                                <Text emphasis="semiBold" style={[endFont, { color: ink(choice) }]} disableUiFontScaling>{name(choice, place)}</Text> {figure(value)}
                            </Text>
                        );
                    }) : null}
                    {read ? (
                        <View style={[styles.readout, { left: Math.min(x(at!) + 10, width - READOUT_PX) }]}>
                            <Text variant="body" emphasis="semiBold" style={styles.strong}>{spokenDay(read.at)}</Text>
                            {choices.map((choice, place) => {
                                const value = of(read, choice.id)?.value ?? null;
                                return (
                                    <View key={choice.id} style={styles.readRow}>
                                        <Text variant="body" style={styles.quiet}>{name(choice, place)}</Text>
                                        <Text variant="body" style={styles.strong}>{value === null ? '–' : figure(value)}</Text>
                                    </View>
                                );
                            })}
                        </View>
                    ) : null}
                </View>
            )}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    scale: { position: 'absolute', left: 0, width: LEFT - 10, textAlign: 'right', color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    day: { position: 'absolute', bottom: 0, color: theme.colors.text.secondary },
    note: { position: 'absolute', top: TOP + 4, color: theme.colors.text.secondary },
    end: { position: 'absolute', fontVariant: ['tabular-nums'] },
    readout: { position: 'absolute', top: TOP, width: READOUT_PX - 4, gap: theme.space.s2, paddingVertical: theme.space.s8, paddingHorizontal: theme.space.s12, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.elevated },
    readRow: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s8 },
    strong: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary },
}));
