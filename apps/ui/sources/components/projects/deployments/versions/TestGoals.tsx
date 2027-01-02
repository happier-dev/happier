import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { measureFigure, measureOf, measureTitle, uncountedWords, versionBeside, type DeploymentTestReading, type TestMeasure } from './testReading';
import { FIRST_LINE_DAY, TestLine } from './TestLine';
import { VersionBadge } from './VersionBadge';
import { unversionedNote } from './unversionedNote';
import { VersionNotes } from './VersionNotes';
import { versionLetter } from './versionWords';

export type TestGroup = 'all' | 'phones' | 'computers';

/** A difference to today's version in the words of its kind. */
function besideWords(kind: TestMeasure['kind'], unit: string, difference: number, range: Readonly<{ lower: number; upper: number }> | null): Readonly<{ sure: boolean; strong: string; rest: string }> {
    const amount = measureFigure(kind, unit, Math.abs(difference));
    const sure = range !== null && (range.lower > 0 || range.upper < 0);
    const strong = amount === measureFigure(kind, unit, 0) ? t('visitorVersions.theSame')
        : t(kind === 'latency' ? (difference > 0 ? 'visitorVersions.slowerBy' : 'visitorVersions.fasterBy') : difference > 0 ? 'visitorVersions.moreBy' : 'visitorVersions.fewerBy', { amount });
    if (!sure) return { sure, strong, rest: t('visitorVersions.canBeChance') };
    const [low, high] = [Math.abs(range.lower), Math.abs(range.upper)].sort((a, b) => a - b);
    return { sure, strong, rest: t('visitorVersions.somewhereBetween', { low: measureFigure(kind, unit, low!), high: measureFigure(kind, unit, high!) }) };
}

/** One number after the other: press it, and what stands below shows it, every version beside today's. */
export const TestGoals = React.memo(function TestGoals({ reading, grouped, group, onGroup, choices, over, winnerId, days, day, spokenDay, replaced, onAskAboutEvent }: Readonly<{
    reading: DeploymentTestReading;
    /** The same numbers for phones or computers; null while they are read or when nobody can say. */
    grouped: DeploymentTestReading | null;
    group: TestGroup;
    /** Absent when what a visitor used isn't known. */
    onGroup?: (group: TestGroup) => void;
    choices: readonly DeploymentVersionChoiceView[];
    over: boolean;
    /** The version the finished numbers or a person chose. */
    winnerId: string | null;
    days: number;
    day: (atMs: number) => string;
    spokenDay: (atMs: number) => string;
    replaced: boolean;
    /** Lets an agent look at how this measure's event is sent. */
    onAskAboutEvent?: (measureId: string) => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const main = reading.comparison.goals.find((goal) => goal.purpose === 'main') ?? reading.comparison.goals[0];
    const [chosenId, setChosenId] = React.useState<string | null>(null);
    if (!main) return null;
    if (!over && reading.comparison.cohorts.length < FIRST_LINE_DAY) {
        return (
            <View style={[styles.card, styles.early]} testID="visitor-test.goals">
                <Icon name="hourglass" size={18} color={theme.colors.text.secondary} />
                <Text variant="body" style={styles.earlyWords}>{t('visitorVersions.firstNumbers')}</Text>
            </View>
        );
    }
    const originalId = choices.find((choice) => choice.original)?.id ?? null;
    const besideId = winnerId ?? versionBeside(reading.comparison, choices);
    const goals = [main, ...reading.comparison.goals.filter((goal) => goal !== main)];
    const chosen = goals.find((goal) => goal.id === chosenId) ?? main;
    const { title, kind } = measureOf(reading, chosen.id);
    const source = group === 'all' ? reading : grouped;
    const shown = source?.comparison.goals.find((goal) => goal.id === chosen.id);
    const valueOf = (goal: typeof main, id: string | null) => goal.versions.find((version) => version.version === id)?.value ?? null;
    const figureOf = (goal: typeof main, id: string | null) => { const value = valueOf(goal, id); return value === null ? '–' : measureFigure(measureOf(reading, goal.id).kind, goal.unit, value); };
    const main100 = kind === 'rate' && chosen === main;
    const note = group === 'all' || !over || !main100 || !shown || besideId === null ? null : (() => {
        const beside = shown.versions.find((version) => version.version === besideId), range = shown.contrasts.find((contrast) => contrast.version === besideId)?.range;
        if (!beside || beside.value === null || valueOf(shown, originalId) === null) return null;
        const place = choices.findIndex((choice) => choice.id === besideId);
        const words = { version: versionLetter(place), now: figureOf(shown, besideId), before: figureOf(shown, originalId) };
        return [t(group === 'phones' ? 'visitorVersions.phonesWere' : 'visitorVersions.computersWere', words),
            range && (range.lower > 0 || range.upper < 0) ? '' : t('visitorVersions.groupChance'), t('visitorVersions.groupNoAnswer')].filter(Boolean).join(' ');
    })();
    const unversioned = unversionedNote(reading.comparison, chosen, over, onAskAboutEvent);
    const pair = [originalId, besideId].filter((id) => id !== null);
    const tabs = goals.map((goal) => {
        const selected = goal === chosen;
        const label = measureOf(reading, goal.id).title;
        const role = t(goal === main ? 'visitorVersions.decides' : 'visitorVersions.toLookAt');
        const missing = uncountedWords(reading, goal, pair) === null ? null : t('visitorVersions.notComplete');
        return (
            <Pressable key={goal.id} testID={`visitor-test.goal.${goal.id}`} role="tab" aria-selected={selected} accessibilityState={{ selected }}
                accessibilityLabel={`${label}. ${figureOf(goal, originalId)}, ${figureOf(goal, besideId)}. ${[role, missing].filter(Boolean).join('. ')}`} onPress={() => setChosenId(goal.id)}
                style={({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => [styles.tab, phone ? styles.tabPhone : null, goal === main ? null : styles.tabNext, hovered && !selected ? styles.tabHover : null]}>
                <Text variant="body" style={styles.strong} numberOfLines={1}>{label}</Text>
                <View style={styles.pair}>
                    <Text style={styles.pairBefore} disableUiFontScaling>{figureOf(goal, originalId)}</Text>
                    <Icon name="arrow-right" size={12} color={theme.colors.text.tertiary} />
                    <Text style={[styles.pairNow, over ? null : styles.pairOpen]} disableUiFontScaling>{figureOf(goal, besideId)}</Text>
                </View>
                <Text variant="meta" style={styles.quiet}>{[role, missing].filter(Boolean).join(' · ')}</Text>
                <View style={[styles.rule, selected ? styles.ruleOn : null]} />
            </Pressable>
        );
    });
    return (
        <View style={styles.all}>
            <View style={styles.card} testID="visitor-test.goals">
                {goals.length < 2 ? null : phone ? <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabRow} role="tablist">{tabs}</ScrollView>
                    : <View style={[styles.tabs, styles.tabRow]} role="tablist">{tabs}</View>}
                <View style={[styles.head, phone ? styles.headPhone : null]}>
                    <View style={phone ? null : styles.headWords}>
                        <Text variant="label" emphasis="semiBold" style={styles.strong}>{measureTitle({ title, kind })}</Text>
                        <Text variant="body" style={styles.quiet}>{t(kind === 'latency' || chosen.direction === 'lower' ? 'visitorVersions.lessIsBetter' : chosen === main ? 'visitorVersions.byDayGiven' : 'visitorVersions.notWhatDecides')}</Text>
                    </View>
                    {onGroup ? <SegmentedTabBar<TestGroup> compact={!phone} segmentSizing={phone ? undefined : 'content'} testIDPrefix="visitor-test.group" accessibilityLabel={t('visitorVersions.whoLabel')} activeTabId={group} onSelectTab={onGroup}
                        tabs={[{ id: 'all', label: t('visitorVersions.everybody') }, { id: 'phones', label: t('visitorVersions.phones') }, { id: 'computers', label: t('visitorVersions.computers') }]} /> : null}
                </View>
                <View style={styles.values}>
                    {choices.map((choice, index) => {
                        const version = shown?.versions.find((candidate) => candidate.version === choice.id);
                        const contrast = shown?.contrasts.find((candidate) => candidate.version === choice.id);
                        const beside = over && kind !== 'rate' && !choice.original && contrast?.difference != null ? besideWords(kind, chosen.unit, contrast.difference, contrast.range) : null;
                        const uncounted = source && shown ? uncountedWords(source, shown, [choice.id]) : null;
                        const won = over && choice.id === winnerId && (chosen === main || beside?.sure === true);
                        return (
                            <View key={choice.id} style={[styles.value, phone ? styles.valuePhone : null]} testID={`visitor-test.value.${choice.id}`}>
                                <VersionBadge original={choice.original} index={index} winner={won} replaced={replaced} />
                                <View style={styles.valueWords}>
                                    <Text style={[styles.pairNow, won ? styles.won : null]} disableUiFontScaling>{version?.value == null ? '–' : measureFigure(kind, chosen.unit, version.value)}</Text>
                                    <Text variant="meta" style={styles.range}>{uncounted ?? (version?.range ? t('visitorVersions.rangeOnly', { low: measureFigure(kind, chosen.unit, version.range.lower), high: measureFigure(kind, chosen.unit, version.range.upper) }) : ' ')}</Text>
                                    {beside ? <Text variant="meta" style={styles.quiet}><Text variant="meta" emphasis="semiBold" style={styles.strong}>{beside.strong}</Text>, {beside.rest}</Text> : null}
                                </View>
                            </View>
                        );
                    })}
                </View>
                {shown?.series && shown.series.length >= FIRST_LINE_DAY && source ? (
                    <View style={styles.line}>
                        <TestLine series={shown.series} cohorts={source.comparison.cohorts} choices={choices} kind={kind} unit={chosen.unit} days={days} focusId={over && (winnerId !== null || reading.comparison.case !== 'stopped') ? besideId : null}
                            title={title} day={day} spokenDay={spokenDay} replaced={replaced} />
                    </View>
                ) : null}
            </View>
            {unversioned ? <View style={styles.note}><VersionNotes notes={[unversioned]} /></View> : null}
            {note ? <View style={styles.note}><VersionNotes notes={[{ id: 'group', icon: 'eye', text: note }]} /></View> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    all: { gap: theme.space.s14 },
    card: { overflow: 'hidden', borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    early: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s10, paddingVertical: 34, paddingHorizontal: theme.space.s20 },
    earlyWords: { flexShrink: 1, color: theme.colors.text.secondary },
    tabs: { flexGrow: 0, borderBottomWidth: 1, borderBottomColor: theme.colors.border.divider },
    tabRow: { flexDirection: 'row' },
    tab: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: theme.space.s2, paddingTop: theme.space.s14, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12 },
    tabPhone: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', minWidth: 148 },
    tabNext: { borderLeftWidth: 1, borderLeftColor: theme.colors.border.divider },
    tabHover: { backgroundColor: theme.colors.surface.hover },
    rule: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 2.5, backgroundColor: 'transparent' },
    ruleOn: { backgroundColor: theme.colors.text.primary },
    pair: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    pairBefore: { ...Typography.default('medium'), fontSize: 17, lineHeight: 28, color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    pairNow: { ...Typography.default('semiBold'), fontSize: 22, lineHeight: 28, letterSpacing: -0.5, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    pairOpen: { color: theme.colors.text.secondary },
    head: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16, paddingTop: theme.space.s16, paddingHorizontal: theme.space.s16 },
    headPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s12 },
    headWords: { flex: 1 },
    values: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12, paddingTop: theme.space.s14, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s6 },
    value: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, flexGrow: 1, flexShrink: 1, flexBasis: 110, paddingTop: 3 },
    valuePhone: { flexBasis: '40%' },
    valueWords: { flexShrink: 1, marginTop: -3 },
    range: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    line: { paddingTop: theme.space.s8, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s14 },
    note: { padding: theme.space.s12, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    strong: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    won: { color: theme.colors.state.success.foreground },
}));
