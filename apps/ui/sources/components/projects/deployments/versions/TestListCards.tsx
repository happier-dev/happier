import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentChangeView, DeploymentVersionChoiceView, DeploymentVersionView } from './deploymentVersionViews';
import { fallsBehindToday, testFallbackId } from './testFallback';
import { testJustBegun, testPaused } from './testNow';
import type { DeploymentTestReading, TestAnswer } from './testReading';
import { sharesAreEven, uncountedWords, visitorsPerWeek } from './testReading';
import { VersionFigure } from './VersionFigure';
import { shareLine, VersionLanes, type VersionLaneLine } from './VersionLanes';
import { VersionPicture, versionsStandAsPages } from './VersionPicture';
import { VersionStack } from './VersionStack';
import { VersionStrip } from './VersionStrip';
import { changeTitle, testLeavesSomeOut, versionNameAlone } from './versionWords';

type Entry = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView; reading: DeploymentTestReading | null; answer: TestAnswer | null; words: string; onOpen: (key: string) => void }>;
type Hover = Readonly<{ pressed: boolean; hovered?: boolean }>;

const originalOf = (version: DeploymentVersionView) => version.choices.find((choice) => choice.original) ?? version.choices[0]!;
const keptOf = (version: DeploymentVersionView) => version.test?.state === 'kept' ? version.choices.find((choice) => choice.id === version.test?.keptVersionId) : undefined;
const otherThan = (version: DeploymentVersionView, front: DeploymentVersionChoiceView) => front.original ? version.choices.find((choice) => !choice.original) ?? front : originalOf(version);

/** The versions large, with how many get each and what they brought so far. */
export const RunningTestLanes = React.memo(function RunningTestLanes({ version, reading }: Pick<Entry, 'version' | 'reading'>) {
    const running = version.test?.state === 'running' && !testPaused(version.test);
    const shares = React.useMemo(() => version.choices.map((choice) => version.test?.shares.find((share) => share.versionId === choice.id)?.percent ?? 0), [version]);
    // Paused, and after the last day for new visitors, everybody new gets what the test falls back to.
    const arriving = React.useMemo(() => running ? shares : version.choices.map((choice) => choice.id === testFallbackId(version.serving) ? 100 : 0), [running, shares, version]);
    const leavesSomeOut = testLeavesSomeOut(version);
    const line = React.useCallback((_: unknown, index: number): VersionLaneLine | null => reading ? null : shareLine(shares[index]!, running, leavesSomeOut), [leavesSomeOut, reading, running, shares]);
    const below = React.useMemo(() => reading ? (choice: DeploymentVersionChoiceView, _: number, widthPx: number) => (
        <VersionFigure reading={reading} versionId={choice.id} widthPx={widthPx} size="normal" winner={false} close={false} over={false} />
    ) : undefined, [reading]);
    return <VersionLanes choices={version.choices} shares={shares} arriving={arriving} active={running} line={line} below={below} perWeek={reading ? visitorsPerWeek(reading.comparison) : null} />;
});

/** What a test asks about, small: the version it ended with or suggests in front, the other one behind it. */
export const TestPicture = React.memo(function TestPicture({ version, answer }: Pick<Entry, 'version' | 'answer'>) {
    const front = version.test?.state === 'kept' ? keptOf(version) ?? originalOf(version)
        : version.choices.find((choice) => choice.id === answer?.versionId) ?? originalOf(version);
    return <VersionStack front={front} back={otherThan(version, front)} small />;
});

/** What a finished test left behind, in one sentence. */
export function doneTestLine({ version, reading, answer, words }: Pick<Entry, 'version' | 'reading' | 'answer' | 'words'>): string {
    const kept = keptOf(version);
    return kept && !kept.original ? t('visitorVersions.keptName', { name: versionNameAlone(kept, version.choices) })
        : version.test?.state === 'stopped' ? fallsBehindToday(version.serving) ? `${t('visitorVersions.histStopped')}.` : t('visitorVersions.stoppedRow')
        : reading?.comparison.case === 'too-close' ? t('visitorVersions.noDifference') : answer && version.test?.state === 'decide' ? `${answer.title}.` : kept ? `${t('visitorVersions.stayedTitle')}.` : words;
}

/** A test that runs: the versions large, how many get each and what they brought so far. */
export const RunningTestCard = React.memo(function RunningTestCard({ change, version, reading, words, nowMs, onOpen }: Entry & Readonly<{ nowMs: number }>) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(change)}. ${words}`}
            onPress={() => onOpen(change.key)} style={({ hovered }: Hover) => [styles.card, hovered ? styles.cardHovered : null]}>
            <View style={styles.cardHead}>
                <Text variant="heading" emphasis="semiBold" style={styles.cardTitle}>{changeTitle(change)}</Text>
                <Text variant="body" style={styles.quiet}>{words}</Text>
                <View style={styles.chevron}><Icon name="caret-right" size={14} color={theme.colors.text.secondary} /></View>
            </View>
            <RunningTestLanes version={version} reading={testJustBegun(version.test, nowMs) ? null : reading} />
        </Pressable>
    );
});

/** A test that has not begun: small pictures, its question and what it waits for. */
export const ReadyTestCard = React.memo(function ReadyTestCard({ change, version, words, onOpen }: Entry) {
    const { theme } = useUnistyles();
    // Pages are known by their top, so they may lie on each other; two words or numbers stand beside each other to be read.
    const beside = version.choices.length === 2 && !versionsStandAsPages(version.choices);
    return (
        <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(change)}. ${words}`}
            onPress={() => onOpen(change.key)} style={({ hovered }: Hover) => [styles.card, styles.ready, hovered ? styles.cardHovered : null]}>
            <View style={styles.minis}>
                {version.choices.map((choice, index) => <View key={choice.id} style={[styles.mini, index > 0 ? beside ? styles.miniBeside : styles.miniOver : null]}><VersionPicture version={choice} page /></View>)}
            </View>
            <View style={styles.grow}>
                <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(change)}</Text>
                <Text variant="body" style={styles.quiet}>{words}</Text>
            </View>
            <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
        </Pressable>
    );
});

/** A finished test that waits for somebody's choice. */
export const WaitingTestCard = React.memo(function WaitingTestCard({ change, version, reading, answer, words, onOpen }: Entry) {
    const original = originalOf(version);
    const front = version.choices.find((choice) => choice.id === answer?.versionId) ?? otherThan(version, original);
    const goal = reading?.comparison.goals.find((candidate) => candidate.purpose === 'main');
    const people = goal ? Math.min(...goal.versions.map((entry) => entry.n)) : 0;
    // Where some couldn't be counted, the smallest number isn't what each version had.
    const even = sharesAreEven(version.test?.shares ?? []) && !(reading && goal && uncountedWords(reading, goal, version.choices.map((choice) => choice.id)));
    const near = people >= 100 ? Math[even ? 'round' : 'floor'](people / 100) * 100 : people;
    return (
        <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${t('visitorVersions.waitsForYou')}. ${changeTitle(change)}. ${answer?.title ?? words}`} onPress={() => onOpen(change.key)} style={styles.waiting}>
            <View style={styles.waitsHead}><View style={styles.waits} /><Text variant="heading" emphasis="semiBold" style={styles.title}>{t('visitorVersions.waitsForYou')}</Text></View>
            <VersionStack front={front} back={otherThan(version, front)} />
            <View style={styles.waitingWords}>
                <Text variant="heading" emphasis="semiBold" style={styles.cardTitle}>{answer?.title ?? t('visitorVersions.chooseTitle')}</Text>
                <Text variant="body" style={styles.title}>{changeTitle(change)}</Text>
                <Text variant="body" style={styles.quiet}>{near > 0 ? t(even ? 'visitorVersions.eachVisitors' : 'visitorVersions.eachVisitorsLeast', { people: formatWithCachedNumberFormatter(near) }) : words}</Text>
            </View>
            {reading ? <VersionStrip choices={version.choices} reading={reading} winnerId={answer?.winner ? answer.versionId : null} /> : null}
        </Pressable>
    );
});

/** A test that is over, with what was kept and what each version brought. */
export const DoneTestRow = React.memo(function DoneTestRow({ change, version, reading, answer, words, phone, first, onOpen, onTakeOut }: Entry & Readonly<{
    phone: boolean;
    first: boolean;
    /** What nobody gets any more is still in the code. */
    onTakeOut?: (key: string) => void;
}>) {
    const { theme } = useUnistyles();
    const { test, choices } = version;
    const kept = keptOf(version);
    const line = doneTestLine({ version, reading, answer, words });
    const endedAtMs = test?.endedAtMs ?? version.changedAtMs;
    const wentBack = !kept || kept.original;
    const several = wentBack && choices.filter((choice) => !choice.original).length > 1;
    return (
        <View style={first ? null : styles.divided}>
            <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(change)}. ${line}`} onPress={() => onOpen(change.key)}
                style={({ hovered }: Hover) => [styles.done, phone ? styles.donePhone : null, hovered ? styles.hovered : null]}>
                <View style={phone ? styles.smallPhone : styles.small}><TestPicture version={version} answer={null} /></View>
                <View style={[styles.grow, phone ? styles.doneWordsPhone : styles.doneWords]}>
                    <View style={styles.grow}>
                        <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(change)}</Text>
                        <Text variant="body" style={styles.quiet}>{line}</Text>
                    </View>
                    {reading ? <View style={phone ? null : styles.doneNumbers}><VersionStrip choices={choices} reading={reading} winnerId={kept && !kept.original ? kept.id : null} replaced={kept !== undefined && !kept.original} /></View> : null}
                </View>
                {phone ? null : <Text variant="meta" style={styles.quiet}>{formatWithCachedDateTimeFormatter(endedAtMs, undefined, { month: 'short' })}</Text>}
            </Pressable>
            {onTakeOut ? (
                <View style={[styles.left, phone ? styles.leftPhone : null]}>
                    <Icon name="code" size={14} color={theme.colors.text.secondary} />
                    <Text variant="body" style={styles.quiet}>{t(several ? 'visitorVersions.newVersionsInCode' : wentBack ? 'visitorVersions.newVersionInCode' : 'visitorVersions.oldVersionInCode')}</Text>
                    <TextLinkButton testID={`visitor-tests.${change.key}.takeOut`} label={t(several ? 'visitorVersions.takeThemOut' : 'visitorVersions.takeItOut')} onPress={() => onTakeOut(change.key)} />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, padding: theme.space.s20 },
    cardHovered: { borderColor: theme.colors.text.tertiary },
    cardHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s12, paddingRight: theme.space.s24, marginBottom: theme.space.s8 },
    cardTitle: { color: theme.colors.text.primary, flexShrink: 1, fontSize: 18, lineHeight: 24, letterSpacing: -0.3 },
    chevron: { position: 'absolute', right: 0, top: theme.space.s4 },
    ready: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, paddingVertical: theme.space.s14, paddingHorizontal: theme.space.s16, borderRadius: theme.borderRadius.xl },
    minis: { flexDirection: 'row' },
    mini: { width: 62, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.base, boxShadow: `0 0 0 2px ${theme.colors.surface.base}, 0 1px 4px rgba(0, 0, 0, 0.2)` },
    miniOver: { marginLeft: -18 },
    miniBeside: { marginLeft: theme.space.s6 },
    waiting: { alignItems: 'stretch' },
    waitsHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s14 },
    waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
    waitingWords: { marginTop: theme.space.s14, marginBottom: theme.space.s10 },
    done: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, paddingVertical: theme.space.s12, borderRadius: theme.borderRadius.lg },
    donePhone: { alignItems: 'flex-start', gap: theme.space.s14 },
    hovered: { backgroundColor: theme.colors.surface.hover },
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    small: { width: 132 },
    smallPhone: { width: 104 },
    doneWords: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    doneNumbers: { flexShrink: 0, maxWidth: '50%' },
    doneWordsPhone: { gap: theme.space.s8 },
    left: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, marginLeft: 148, marginTop: -theme.space.s6, marginBottom: theme.space.s12 },
    leftPhone: { marginLeft: 118 },
    grow: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
