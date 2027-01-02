import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { flagAppName } from './FlagApps';
import { testDays, testEndedAtMs, testPaused } from './testNow';
import { measureFigure, measureOf, measureSuffix, type DeploymentTestReading, type TestAnswer } from './testReading';
import { VersionBadge } from './VersionBadge';
import { VersionPicture } from './VersionPicture';
import { changeTitle, testPagePath, versionLetter, versionTestRuns } from './versionWords';

const PICTURE_PX = 104;

/** One test among many: what it asks and where, each version with its number, and where it stands. */
export const TestRow = React.memo(function TestRow({ change, version, reading, answer, words, nowMs, done, first, moreHere, phone, onOpen }: Readonly<{
    change: DeploymentChangeView;
    version: DeploymentVersionView;
    reading: DeploymentTestReading | null;
    /** Only once the test may say one. */
    answer: TestAnswer | null;
    words: string;
    nowMs: number;
    /** Nobody has to choose any more. */
    done: boolean;
    first: boolean;
    /** So many other tests run on the same page. */
    moreHere: number;
    phone: boolean;
    onOpen: (key: string) => void;
}>) {
    const { theme } = useUnistyles();
    const { test } = version;
    const goal = reading?.comparison.goals.find((candidate) => candidate.purpose === 'main');
    const kept = test?.state === 'kept' ? version.choices.findIndex((choice) => choice.id === test.keptVersionId) : -1;
    const keptNew = kept >= 0 && !version.choices[kept]!.original;
    const measure = goal && reading ? measureOf(reading, goal.id) : null;
    const people = goal?.versions.reduce((sum, entry) => sum + entry.n, 0) ?? 0;
    const runs = versionTestRuns(version);
    const days = runs && test ? testDays(test, nowMs) : null;
    // A finished test says what was kept, which may be another version than the better one.
    const said = done ? keptNew ? t('visitorVersions.keptVersion', { version: versionLetter(kept) }) : reading?.comparison.case === 'too-close' ? t('visitorVersions.noDifferenceShort') : test?.state === 'decide' ? answer?.title ?? words : words
        : answer?.title ?? (days && !testPaused(test) ? t('visitorVersions.daysLeft', { count: Math.max(1, days.all - days.gone) }) : words);
    const won = !done && answer?.winner === true;
    const below = done ? formatWithCachedDateTimeFormatter(testEndedAtMs(version), undefined, { month: 'long' })
        : people > 0 ? t('visitorVersions.people', { people: formatWithCachedNumberFormatter(people) }) : null;
    // The website is where a test is expected; only another app is named.
    const app = version.askedBy?.includes('website') ? '' : (version.askedBy ?? []).map(flagAppName).join(', ');
    const path = testPagePath(version);
    const counted = measure ? [measureSuffix(measure.kind, false), measure.title].filter(Boolean).join(' ') : '';
    const sharing = moreHere > 0 ? t('visitorVersions.moreHere', { count: moreHere }) : null;
    const open = () => onOpen(change.key);
    const fourAcross = phone && version.choices.length === 4;
    const state = (
        <View style={phone ? styles.statePhone : styles.state}>
            <Text variant="body" emphasis={won ? 'semiBold' : done || test?.state === 'planned' ? 'regular' : 'medium'} style={[won ? styles.won : styles.title, phone ? styles.shrinks : null]}>{said}</Text>
            {days ? <MeterBar tone="neutral" height={4} fillColor={theme.colors.text.primary} fillFraction={days.gone / days.all} style={phone ? styles.barPhone : styles.bar} /> : null}
            {below ? <Text variant="meta" style={styles.quiet}>{below}</Text> : null}
        </View>
    );
    return (
        <View style={first ? null : styles.divided}>
            <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={[changeTitle(change), said, ...(sharing ? [sharing, t('visitorVersions.moreHereWhy')] : [])].join('. ').replaceAll('.. ', '. ')}
                onPress={open} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, phone ? styles.rowPhone : null, hovered ? styles.rowHovered : null]}>
                <View style={phone ? null : styles.words}>
                    <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(change)}</Text>
                    <View style={styles.line}>
                        {app || path || counted ? (
                            <Text variant="body" style={[styles.quiet, styles.shrinks]} numberOfLines={2}>
                                {app}{app && path ? ' · ' : ''}{path ? <Text variant="meta" style={styles.path}>{path}</Text> : null}{(app || path) && counted ? ' · ' : ''}{counted}
                            </Text>
                        ) : change.sentence ? <Text variant="body" style={[styles.quiet, styles.shrinks]} numberOfLines={2}>{change.sentence}</Text> : null}
                        {sharing ? (
                            // On a phone the help text takes the touch, so it opens the test like the rest of the row.
                            <Tooltip label={t('visitorVersions.moreHereWhy')} accessibilityLabel={`${sharing}. ${t('visitorVersions.moreHereWhy')}`} focusable={false} onPress={Platform.OS === 'web' ? undefined : open} style={styles.more}>
                                <Icon name="stack-simple" size={13} color={theme.colors.text.secondary} />
                                <Text variant="body" style={styles.quiet}>{sharing}</Text>
                            </Tooltip>
                        ) : null}
                    </View>
                </View>
                <View style={[styles.versions, fourAcross ? styles.versionsFour : null]}>
                    {version.choices.map((choice, index) => {
                        const measured = goal?.versions.find((entry) => entry.version === choice.id);
                        const best = kept >= 0 ? keptNew && kept === index : answer?.winner === true && answer.versionId === choice.id;
                        return (
                            <View key={choice.id} style={[styles.version, fourAcross ? styles.versionFour : null]}>
                                <VersionPicture version={choice} heightPx={60} />
                                <View style={[styles.figure, fourAcross ? styles.figureFour : null]}>
                                    <VersionBadge original={choice.original} index={index} winner={best} replaced={keptNew} />
                                    {goal && measure && measured?.value != null ? <Text variant="heading" emphasis="semiBold" style={[styles.number, best ? styles.won : styles.title]}>{measureFigure(measure.kind, goal.unit, measured.value)}</Text> : null}
                                </View>
                                {runs && goal && measure && measured?.range ? <Text variant="micro" style={[styles.number, styles.quiet]}>{t('visitorVersions.rangeOnly', { low: measureFigure(measure.kind, goal.unit, measured.range.lower), high: measureFigure(measure.kind, goal.unit, measured.range.upper) })}</Text> : null}
                            </View>
                        );
                    })}
                </View>
                {state}
                {phone ? null : <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />}
            </Pressable>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24, padding: theme.space.s12, marginHorizontal: -theme.space.s12, borderRadius: theme.borderRadius.lg },
    rowPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s10, paddingVertical: theme.space.s14 },
    rowHovered: { backgroundColor: theme.colors.surface.hover },
    words: { flex: 1, minWidth: 0 },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s10 },
    more: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    path: { ...Typography.mono(), color: theme.colors.text.secondary },
    versions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12, maxWidth: PICTURE_PX * 4 + theme.space.s12 * 3 },
    versionsFour: { flexWrap: 'nowrap', gap: theme.space.s8 },
    version: { width: PICTURE_PX },
    versionFour: { flexShrink: 1, minWidth: 0 },
    figure: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 20, marginTop: theme.space.s6 },
    // A long number goes below its letter instead of into the next version.
    figureFour: { flexWrap: 'wrap' },
    number: { fontVariant: ['tabular-nums'] },
    state: { width: 128 },
    statePhone: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    bar: { marginTop: theme.space.s6, marginBottom: theme.space.s4 },
    barPhone: { flexGrow: 1, flexBasis: 0, minWidth: 40 },
    title: { color: theme.colors.text.primary },
    won: { color: theme.colors.state.success.foreground },
    quiet: { color: theme.colors.text.secondary },
    shrinks: { flexShrink: 1 },
}));
