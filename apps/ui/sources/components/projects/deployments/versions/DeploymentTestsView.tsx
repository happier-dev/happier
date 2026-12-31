import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { VersionsToolbar } from './VersionsToolbar';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { useDeviceType } from '@/utils/platform/responsive';
import { testAnswer, type DeploymentTestReading, type TestAnswer } from './testReading';
import { DoneTestRow, ReadyTestCard, RunningTestCard, WaitingTestCard } from './TestListCards';
import { todayWords } from './testFallback';
import { testPaused, testProgressWords, testWaits, versionsKeptUntil } from './testNow';
import { TestRow } from './TestRow';
import { useDeploymentTestReadings, type DeploymentTestReadSource } from './useDeploymentTestReadings';
import { VersionsEmpty } from './VersionsEmpty';
import { changeTitle, versionLetter, versionTestRuns, versionValueWords } from './versionWords';

export type DeploymentTestEntry = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView }>;

/** The tests in the Project or in one Environment, in the order waiting, running, finished. */
export function deploymentTestEntries(changes: readonly DeploymentChangeView[], environmentId?: string): readonly DeploymentTestEntry[] {
    const rank = (version: DeploymentVersionView) => testWaits(version.test) ? 0
        : version.test?.state === 'draft' ? 1 : versionTestRuns(version) ? 2 : version.test?.state === 'planned' ? 3 : 4;
    return changes.flatMap((change) => change.environments.flatMap((version) =>
        version.test && (environmentId === undefined || version.environmentId === environmentId) ? [{ change, version }] : [],
    )).sort((a, b) => rank(a.version) - rank(b.version) || b.version.changedAtMs - a.version.changedAtMs);
}

function testStateLine(version: DeploymentVersionView, nowMs: number, row: boolean): string {
    const { test, changedAtMs } = version;
    if (testPaused(test)) return t('visitorVersions.paused');
    if (test && versionTestRuns(version)) return testProgressWords(test, version.serving, nowMs, row) ?? t('visitorVersions.startedAt', { when: formatMoment(test.startedAtMs ?? changedAtMs, nowMs) });
    if (test?.state === 'stopped') return t('visitorVersions.histStopped');
    if (test?.state === 'kept') {
        const kept = version.choices.findIndex((choice) => choice.id === test.keptVersionId);
        return kept < 0 || version.choices[kept]!.original ? t('visitorVersions.stayedTitle') : t('visitorVersions.chosenTitle', { version: versionLetter(kept) });
    }
    if (test && testWaits(test)) return t(versionsKeptUntil(test, nowMs) === null ? 'visitorVersions.untilYouChoose' : 'visitorVersions.newUntilYouChoose', { version: todayWords(version.serving) });
    return test?.state === 'planned' ? testProgressWords(test, version.serving, nowMs, true) ?? t('visitorVersions.planned') : t('visitorVersions.readyRow');
}

/** What a test says of itself: its answer once it may say one, and where it stands. */
export function describeDeploymentTest(version: DeploymentVersionView, reading: DeploymentTestReading | null, nowMs: number, row: boolean): Readonly<{ answer: TestAnswer | null; words: string }> {
    const { test } = version;
    const answers = test?.state === 'decide' || test?.state === 'kept' || (!test?.reading && test?.resultOnMs != null && nowMs >= test.resultOnMs);
    return { answer: reading && answers ? testAnswer(reading, version.choices, (atMs) => formatCalendarDate(new Date(atMs), undefined, nowMs), test?.shares) : null, words: testStateLine(version, nowMs, row) };
}

type TestGroup = 'waits' | 'running' | 'planned' | 'done';
const GROUPS: readonly TestGroup[] = ['waits', 'running', 'planned', 'done'];

export function deploymentTestGroup(version: DeploymentVersionView): TestGroup {
    const state = version.test?.state;
    if (state === 'draft' || testWaits(version.test)) return 'waits';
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

/** More tests than this are searched and compared as a list. */
const LARGE_TESTS = 9;
const LARGE_RUNNING = 3;

/** All tests of one Environment. */
export const DeploymentTestsView = React.memo(function DeploymentTestsView({ entries, readingSource, readings, nowMs, visible, onOpen, onNew, onChangePage, onTakeOut, removable }: Readonly<{
    entries: readonly DeploymentTestEntry[];
    readingSource?: DeploymentTestReadSource;
    /** Numbers supplied by a specimen or test, by change key. */
    readings?: Readonly<Record<string, DeploymentTestReading>>;
    nowMs: number;
    visible: boolean;
    onOpen: (key: string) => void;
    onNew?: () => void;
    /** Opens the live page to change it there. */
    onChangePage?: () => void;
    /** Hands the version that wasn't kept to an agent; only for changes in `removable`. */
    onTakeOut?: (key: string) => void;
    removable?: ReadonlySet<string>;
}>) {
    // Many tests are searched and compared; a few stand large, each in the shape of where it is.
    const many = entries.length > LARGE_TESTS || entries.filter(({ version }) => deploymentTestGroup(version) === 'running').length > LARGE_RUNNING;
    const phone = useDeviceType() === 'phone';
    const [query, setQuery] = React.useState('');
    const [state, setState] = React.useState<string | null>(null);
    const [person, setPerson] = React.useState<string | null>(null);
    const wanted = query.trim().toLocaleLowerCase();
    const found = React.useMemo(() => entries.filter(({ change, version }) => [changeTitle(change), change.key, change.sentence, ...version.choices.flatMap((choice) => [choice.name, versionValueWords(choice)])].filter(Boolean).join(' ').toLocaleLowerCase().includes(wanted)
        && (state === null || deploymentTestGroup(version) === state) && (person === null || version.changedByName === person)), [entries, wanted, state, person]);
    const versions = React.useMemo(() => found.map(({ version }) => version), [found]);
    const liveReadings = useDeploymentTestReadings(readingSource, versions);
    if (entries.length === 0) {
        return <VersionsEmpty kind="tests" visible={visible} onNew={onNew} />;
    }
    const running = found.filter(({ version }) => deploymentTestGroup(version) === 'running');
    const groups = GROUPS.map((id) => ({ id, title: groupTitle(id), rows: found.filter(({ version }) => deploymentTestGroup(version) === id) }));
    const people = [...new Set(entries.flatMap(({ version }) => version.changedByName ?? []))].sort((a, b) => a.localeCompare(b));
    const partsOf = ({ change, version }: DeploymentTestEntry) => {
        const reading = (readings ?? liveReadings)[change.key] ?? null;
        return { change, version, reading, ...describeDeploymentTest(version, reading, nowMs, many), onOpen };
    };
    const inState = (...states: readonly (string | undefined)[]) => found.filter(({ version }) => states.includes(version.test?.state));
    const ready = inState('draft', 'planned'), waiting = found.filter(({ version }) => testWaits(version.test)), done = found.filter(({ version }) => deploymentTestGroup(version) === 'done');
    return (
        <ItemList testID="visitor-tests" pageColumn="wide">
            <PageHeader title={t('visitorVersions.tests')} {...(phone ? {} : { alwaysShowTitle: true, actionsPlacement: 'page' as const })}
                {...(onChangePage && !phone ? { actions: <RoundButton testID="visitor-tests.changePage" display="secondary" leading={<Icon name="lightning" size={14} />} title={t('visitorVersions.changePage')} onPress={onChangePage} /> } : {})}
                {...(onNew ? { primaryAction: { title: t('visitorVersions.newTest'), icon: 'plus', testID: 'visitor-tests.new', onPress: onNew } } : {})} />
            <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.list}>
                {many ? <VersionsToolbar testID="visitor-tests" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchTests')} anyLabel={t('visitorVersions.all')} filters={[
                    { id: 'state', title: t('visitorVersions.filterTestState'), value: state, onChange: setState, choices: GROUPS.map((id) => ({ id, title: groupTitle(id) })) },
                    { id: 'person', title: t('visitorVersions.filterPerson'), value: person, onChange: setPerson, choices: people.map((name) => ({ id: name, title: name })) },
                ]} /> : null}
                {found.length === 0 ? <EmptyState testID="visitor-tests.none" layout="centered" title={t('visitorVersions.noTestFound')}
                    primaryAction={{ label: t('visitorVersions.showAll'), onPress: () => { setQuery(''); setState(null); setPerson(null); } }} /> : null}
                {many ? groups.map((group) => group.rows.length === 0 ? null : (
                    <View key={group.id}>
                        <View style={styles.groupHead} accessibilityRole="header">
                            {group.id === 'waits' ? <View style={styles.waits} /> : null}
                            <Text variant="heading" emphasis="semiBold" style={styles.title}>{group.title}</Text>
                            <Text variant="heading" style={styles.words}>{group.rows.length}</Text>
                        </View>
                        {group.rows.map((entry) => <TestRow key={entry.change.key} {...partsOf(entry)} phone={phone} />)}
                    </View>
                )) : <>
                    {ready.length > 0 ? <View style={styles.ready}>{ready.map((entry) => <ReadyTestCard key={entry.change.key} {...partsOf(entry)} />)}</View> : null}
                    {running.map((entry) => <RunningTestCard key={entry.change.key} {...partsOf(entry)} nowMs={nowMs} />)}
                    {waiting.length + done.length > 0 ? (
                        <View style={phone ? styles.lowPhone : styles.low}>
                            {waiting.length > 0 ? <View style={phone ? styles.waitingPhone : done.length > 0 ? styles.waitingSide : styles.waitingAlone}>{waiting.map((entry) => <WaitingTestCard key={entry.change.key} {...partsOf(entry)} />)}</View> : null}
                            {done.length > 0 ? (
                                <View style={phone ? null : styles.done}>
                                    <View style={styles.doneHead} accessibilityRole="header"><Text variant="heading" emphasis="semiBold" style={styles.title}>{t('visitorVersions.done')}</Text></View>
                                    {done.map((entry, index) => <DoneTestRow key={entry.change.key} {...partsOf(entry)} phone={phone} first={index === 0} onTakeOut={removable?.has(entry.change.key) ? onTakeOut : undefined} />)}
                                </View>
                            ) : null}
                        </View>
                    ) : null}
                </>}
            </View></BareSectionContent></ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    list: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    ready: { gap: theme.space.s16 },
    low: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s40 },
    lowPhone: { gap: theme.space.s32 },
    waitingPhone: { gap: theme.space.s32 },
    waitingSide: { width: 340, flexShrink: 1, gap: theme.space.s32 },
    waitingAlone: { width: '100%', maxWidth: 340, gap: theme.space.s32 },
    done: { flex: 1, minWidth: 0 },
    doneHead: { marginBottom: theme.space.s2 },
    title: { color: theme.colors.text.primary, flexShrink: 1 },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
    groupHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s4 },
    waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
}));
