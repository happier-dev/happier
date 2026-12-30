import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatCalendarDate, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { shareLine, VersionLanes, type VersionLaneLine } from './VersionLanes';
import { MANY_VERSIONS, VersionsToolbar } from './VersionsToolbar';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { useDeviceType } from '@/utils/platform/responsive';
import { testAnswer, type DeploymentTestReading } from './testReading';
import { TestRow } from './TestRow';
import { VersionsEmpty } from './VersionsEmpty';
import { changeTitle, versionLetter, versionTestRuns, versionValueWords } from './versionWords';

export type DeploymentTestEntry = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView }>;

/** The tests of one Environment, in the order waiting, running, finished. */
export function deploymentTestEntries(changes: readonly DeploymentChangeView[], environmentId: string): readonly DeploymentTestEntry[] {
    const rank = (version: DeploymentVersionView) => version.test?.state === 'decide' ? 0
        : version.test?.state === 'draft' ? 1 : versionTestRuns(version) ? 2 : version.test?.state === 'planned' ? 3 : 4;
    return changes.flatMap((change) => {
        const version = change.environments.find((candidate) => candidate.environmentId === environmentId);
        return version?.test ? [{ change, version }] : [];
    }).sort((a, b) => rank(a.version) - rank(b.version) || b.version.changedAtMs - a.version.changedAtMs);
}

function useStateLine(nowMs: number) {
    return React.useCallback((version: DeploymentVersionView): string => {
        const { test, changedAtMs } = version;
        if (versionTestRuns(version) && test?.resultOnMs && test.resultOnMs > nowMs) return t('visitorVersions.timeLeft', { time: formatWithCachedNumberFormatter(Math.ceil((test.resultOnMs - nowMs) / DAY_MS), undefined, { style: 'unit', unit: 'day', unitDisplay: 'long' }) });
        if (versionTestRuns(version)) return t('visitorVersions.startedAt', { when: formatMoment(test?.startedAtMs ?? changedAtMs, nowMs) });
        if (test?.state === 'stopped') return t('visitorVersions.histStopped');
        if (test?.state === 'kept') {
            const kept = version.choices.findIndex((choice) => choice.id === test.keptVersionId);
            return kept < 0 || version.choices[kept]!.original ? t('visitorVersions.stayedTitle') : t('visitorVersions.chosenTitle', { version: versionLetter(kept) });
        }
        if (test?.state === 'decide') return t('visitorVersions.untilYouChoose');
        return test?.state === 'planned' ? t('visitorVersions.planned') : t('visitorVersions.waitsForStart');
    }, [nowMs]);
}

const RunningCard = React.memo(function RunningCard({ entry, words, onOpen }: Readonly<{ entry: DeploymentTestEntry; words: string; onOpen: (key: string) => void }>) {
    const { theme } = useUnistyles();
    const { change, version } = entry;
    const shares = React.useMemo(() => version.choices.map((choice) => version.test?.shares.find((share) => share.versionId === choice.id)?.percent ?? 0), [version]);
    const line = React.useCallback((_: unknown, index: number): VersionLaneLine => shareLine(shares[index]!, version.test?.state === 'running'), [shares, version]);
    return (
        <Pressable testID={`visitor-tests.${change.key}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(change)}. ${words}`}
            onPress={() => onOpen(change.key)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.card, hovered ? styles.cardHovered : null]}>
            <View style={styles.cardHead}>
                <Text variant="heading" emphasis="semiBold" style={styles.title}>{changeTitle(change)}</Text>
                <Text variant="body" style={styles.words}>{words}</Text>
                <View style={styles.chevron}><Icon name="caret-right" size={14} color={theme.colors.text.secondary} /></View>
            </View>
            <VersionLanes choices={version.choices} shares={shares} active={version.test?.state === 'running'} line={line} />
        </Pressable>
    );
});

type TestGroup = 'waits' | 'running' | 'planned' | 'done';
const GROUPS: readonly TestGroup[] = ['waits', 'running', 'planned', 'done'];

function groupOf(version: DeploymentVersionView): TestGroup {
    const state = version.test?.state;
    if (state === 'draft' || state === 'decide') return 'waits';
    if (versionTestRuns(version)) return 'running';
    return state === 'planned' ? 'planned' : 'done';
}

function groupTitle(group: TestGroup): string {
    switch (group) {
        case 'waits': return t('visitorVersions.waitsForYou');
        case 'running': return t('visitorVersions.running');
        case 'planned': return t('visitorVersions.planned');
        case 'done': return t('visitorVersions.done');
    }
}

const NO_READINGS: Readonly<Record<string, DeploymentTestReading>> = {};
const DAY_MS = 86_400_000;

/** All tests of one Environment. */
export const DeploymentTestsView = React.memo(function DeploymentTestsView({ entries, readings = NO_READINGS, nowMs, visible, onOpen, onNew }: Readonly<{
    entries: readonly DeploymentTestEntry[];
    /** Numbers by change key, as far as they were read. */
    readings?: Readonly<Record<string, DeploymentTestReading>>;
    nowMs: number;
    visible: boolean;
    onOpen: (key: string) => void;
    onNew?: () => void;
}>) {
    const stateLine = useStateLine(nowMs);
    const phone = useDeviceType() === 'phone';
    const [query, setQuery] = React.useState('');
    const [state, setState] = React.useState<string | null>(null);
    const [person, setPerson] = React.useState<string | null>(null);
    if (entries.length === 0) {
        return <VersionsEmpty kind="tests" visible={visible} onNew={onNew} />;
    }
    const wanted = query.trim().toLocaleLowerCase();
    const found = entries.filter(({ change, version }) => [changeTitle(change), change.key, change.sentence, ...version.choices.flatMap((choice) => [choice.name, versionValueWords(choice.value)])].filter(Boolean).join(' ').toLocaleLowerCase().includes(wanted)
        && (state === null || groupOf(version) === state) && (person === null || version.changedByName === person));
    const running = found.filter(({ version }) => groupOf(version) === 'running');
    const cards = running.length <= 3 ? running : [];
    const groups = GROUPS.map((id) => ({ id, title: groupTitle(id), rows: id === 'running' && cards.length > 0 ? [] : found.filter(({ version }) => groupOf(version) === id) }));
    const people = [...new Set(entries.flatMap(({ version }) => version.changedByName ?? []))].sort((a, b) => a.localeCompare(b));
    const answerOf = ({ change, version }: DeploymentTestEntry) => {
        const reading = readings[change.key];
        const { test } = version;
        return reading && (test?.state === 'decide' || test?.state === 'kept' || (!test?.reading && test?.resultOnMs != null && nowMs >= test.resultOnMs)) ? testAnswer(reading, version.choices, (atMs) => formatCalendarDate(new Date(atMs), undefined, nowMs)) : null;
    };
    return (
        <ItemList testID="visitor-tests" pageColumn="wide">
            <PageHeader title={t('visitorVersions.tests')} alwaysShowTitle actionsPlacement="page"
                {...(onNew ? { primaryAction: { title: t('visitorVersions.newTest'), testID: 'visitor-tests.new', onPress: onNew } } : {})} />
            <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.list}>
                {entries.length >= MANY_VERSIONS ? <VersionsToolbar testID="visitor-tests" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchTests')} anyLabel={t('visitorVersions.all')} filters={[
                    { id: 'state', title: t('visitorVersions.filterTestState'), value: state, onChange: setState, choices: GROUPS.map((id) => ({ id, title: groupTitle(id) })) },
                    { id: 'person', title: t('visitorVersions.filterPerson'), value: person, onChange: setPerson, choices: people.map((name) => ({ id: name, title: name })) },
                ]} /> : null}
                {found.length === 0 ? <EmptyState testID="visitor-tests.none" layout="centered" title={t('visitorVersions.noTestFound')}
                    primaryAction={{ label: t('visitorVersions.showAll'), onPress: () => { setQuery(''); setState(null); setPerson(null); } }} /> : null}
                {cards.map((entry) => <RunningCard key={entry.change.key} entry={entry} words={stateLine(entry.version)} onOpen={onOpen} />)}
                {groups.map((group) => group.rows.length === 0 ? null : (
                    <View key={group.id}>
                        <View style={styles.groupHead} accessibilityRole="header">
                            {group.id === 'waits' ? <View style={styles.waits} /> : null}
                            <Text variant="heading" emphasis="semiBold" style={styles.title}>{group.title}</Text>
                            {entries.length >= MANY_VERSIONS ? <Text variant="heading" style={styles.words}>{group.rows.length}</Text> : null}
                        </View>
                        {group.rows.map((entry) => <TestRow key={entry.change.key} change={entry.change} version={entry.version} reading={readings[entry.change.key] ?? null} answer={answerOf(entry)} words={stateLine(entry.version)} phone={phone} onOpen={onOpen} />)}
                    </View>
                ))}
            </View></BareSectionContent></ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    list: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    card: { borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, padding: theme.space.s20 },
    cardHovered: { borderColor: theme.colors.text.tertiary },
    cardHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s12, paddingRight: theme.space.s24, marginBottom: theme.space.s12 },
    chevron: { position: 'absolute', right: 0, top: theme.space.s4 },
    title: { color: theme.colors.text.primary, flexShrink: 1 },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
    groupHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s4 },
    waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
}));
