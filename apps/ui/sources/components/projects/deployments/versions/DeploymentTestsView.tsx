import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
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
import { flagAppName } from './FlagApps';
import { VersionsToolbar } from './VersionsToolbar';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { useDeviceType } from '@/utils/platform/responsive';
import { testAnswer, type DeploymentTestReading, type TestAnswer } from './testReading';
import { DoneTestRow, ReadyTestCard, RunningTestCard, WaitingTestCard } from './TestListCards';
import { todayWords } from './testFallback';
import { testEndedAtMs, testPaused, testProgressWords, testWaits, versionsKeptUntil } from './testNow';
import { TestRow } from './TestRow';
import { comparedVersionChoices } from './testVersionChoices';
import { useDeploymentTestReadings, type DeploymentTestReadSource } from './useDeploymentTestReadings';
import { VersionsEmpty } from './VersionsEmpty';
import { changeTitle, testPagePath, versionLetter, versionTestRuns, versionValueWords } from './versionWords';

export type DeploymentTestEntry = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView }>;

/** The tests in the Project or in one Environment, in the order waiting, running, planned, finished. */
export function deploymentTestEntries(changes: readonly DeploymentChangeView[], environmentId?: string): readonly DeploymentTestEntry[] {
    return changes.flatMap((change) => change.environments.flatMap((version) =>
        version.test && (environmentId === undefined || version.environmentId === environmentId) ? [{ change, version }] : [],
    )).sort((a, b) => GROUPS.indexOf(deploymentTestGroup(a.version)) - GROUPS.indexOf(deploymentTestGroup(b.version))
        || Number(a.version.test?.state === 'draft') - Number(b.version.test?.state === 'draft')
        || b.version.changedAtMs - a.version.changedAtMs);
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

/** One page of one site, whatever its address carries behind the path. */
function testPage({ pageAddress }: DeploymentVersionView): string | null {
    if (!pageAddress) return null;
    const { host, pathname } = new URL(pageAddress);
    return host + pathname;
}

/** More tests than this are searched and compared as a list. */
const LARGE_TESTS = 9;
const LARGE_RUNNING = 3;
/** So many finished tests are shown first. */
const FIRST_DONE = 6;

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
    const [app, setApp] = React.useState<string | null>(null);
    const [page, setPage] = React.useState<string | null>(null);
    const [allDone, setAllDone] = React.useState(false);
    const wanted = query.trim().toLocaleLowerCase();
    const found = React.useMemo(() => entries.filter(({ change, version }) => {
        if (person !== null && version.changedByName !== person) return false;
        if (app !== null && !version.askedBy?.some((kind) => kind === app)) return false;
        if (page !== null && testPagePath(version) !== page) return false;
        const group = deploymentTestGroup(version);
        if (state !== null && group !== state) return false;
        if (!wanted) return true;
        return [
            changeTitle(change), change.key, change.sentence, version.pageAddress, version.changedByName, groupTitle(group),
            ...(version.askedBy ?? []).map(flagAppName),
            ...version.choices.flatMap((choice) => [choice.name, versionValueWords(choice)]),
        ].filter(Boolean).join(' ').toLocaleLowerCase().includes(wanted);
    }), [entries, wanted, state, person, app, page]);
    const versions = React.useMemo(() => found.map(({ version }) => version), [found]);
    const liveReadings = useDeploymentTestReadings(readingSource, versions);
    if (entries.length === 0) {
        return <VersionsEmpty kind="tests" visible={visible} onNew={onNew} />;
    }
    const groups: Record<TestGroup, DeploymentTestEntry[]> = { waits: [], running: [], planned: [], done: [] };
    for (const entry of found) groups[deploymentTestGroup(entry.version)].push(entry);
    const { waits, running, planned, done } = groups;
    // Counted over all tests: a search narrows what is shown, not what runs.
    const onPage = new Map<string, number>();
    if (many) {
        for (const { version } of entries) {
            const place = deploymentTestGroup(version) === 'running' ? testPage(version) : null;
            if (place) onPage.set(place, (onPage.get(place) ?? 0) + 1);
        }
        const ends = ({ version }: DeploymentTestEntry) => version.test?.newVisitorsUntilMs ?? Number.MAX_SAFE_INTEGER;
        running.sort((a, b) => ends(a) - ends(b));
        done.sort((a, b) => testEndedAtMs(b.version) - testEndedAtMs(a.version));
    }
    const narrowed = wanted !== '' || state !== null || person !== null || app !== null || page !== null;
    const people = [...new Set(entries.flatMap(({ version }) => version.changedByName ?? []))].sort((a, b) => a.localeCompare(b));
    const apps = [...new Set(entries.flatMap(({ version }) => version.askedBy ?? []))];
    const pages = [...new Set(entries.flatMap(({ version }) => testPagePath(version) ?? []))].sort((a, b) => a.localeCompare(b));
    const partsOf = ({ change, version: saved }: DeploymentTestEntry) => {
        const reading = (readings ?? liveReadings)[change.key] ?? null;
        const choices = reading ? comparedVersionChoices(saved.choices, reading.comparison.versions) : saved.choices;
        const version = choices === saved.choices ? saved : { ...saved, choices };
        return { change, version, reading, ...describeDeploymentTest(version, reading, nowMs, many), onOpen };
    };
    const waiting = waits.filter(({ version }) => version.test?.state !== 'draft');
    const drafts = waits.filter(({ version }) => version.test?.state === 'draft');
    return (
        <ItemList testID="visitor-tests" pageColumn="wide">
            <PageHeader title={t('visitorVersions.tests')} {...(phone ? {} : { alwaysShowTitle: true, actionsPlacement: 'page' as const })}
                {...(onChangePage && !phone ? { actions: <RoundButton testID="visitor-tests.changePage" display="secondary" leading={<Icon name="lightning" size={14} />} title={t('visitorVersions.changePage')} onPress={onChangePage} /> } : {})}
                {...(onNew ? { primaryAction: { title: t('visitorVersions.newTest'), icon: 'plus', testID: 'visitor-tests.new', onPress: onNew } } : {})} />
            <ItemGroup surface="none" header="none"><BareSectionContent><View style={many ? styles.manyList : styles.list}>
                {many ? <VersionsToolbar testID="visitor-tests" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchTests')} anyLabel={t('visitorVersions.all')} filters={[
                    { id: 'app', title: t('visitorVersions.filterApp'), value: app, onChange: setApp, choices: apps.map((id) => ({ id, title: flagAppName(id) })) },
                    { id: 'page', title: t('visitorVersions.whyPage'), value: page, onChange: setPage, choices: pages.map((path) => ({ id: path, title: path })) },
                    { id: 'state', title: t('visitorVersions.filterState'), value: state, onChange: setState, choices: GROUPS.map((id) => ({ id, title: groupTitle(id) })) },
                    { id: 'person', title: t('visitorVersions.filterPerson'), value: person, onChange: setPerson, choices: people.map((name) => ({ id: name, title: name })) },
                ]} /> : null}
                {found.length === 0 ? <EmptyState testID="visitor-tests.none" layout="centered" title={t('visitorVersions.noTestFound')}
                    primaryAction={{ label: t('visitorVersions.showAll'), onPress: () => { setQuery(''); setState(null); setPerson(null); setApp(null); setPage(null); } }} /> : null}
                {many ? GROUPS.map((id) => {
                    const rows = groups[id];
                    if (rows.length === 0) return null;
                    const cut = id === 'done' && !allDone && !narrowed && rows.length > FIRST_DONE;
                    return <View key={id} style={styles.group}>
                        <View style={styles.groupHead} accessibilityRole="header">
                            {id === 'waits' ? <View style={styles.waits} /> : null}
                            <Text variant="heading" emphasis="semiBold" style={styles.title}>{groupTitle(id)}</Text>
                            <Text variant="heading" emphasis="regular" style={styles.words}>{rows.length}</Text>
                        </View>
                        {(cut ? rows.slice(0, FIRST_DONE) : rows).map((entry, index) => <TestRow key={entry.change.key} {...partsOf(entry)} nowMs={nowMs} done={id === 'done'} first={index === 0} phone={phone}
                            moreHere={id === 'running' ? (onPage.get(testPage(entry.version) ?? '') ?? 1) - 1 : 0} />)}
                        {cut ? <View style={styles.all}><TextLinkButton testID="visitor-tests.all.done" label={t('visitorVersions.showAllCount', { count: rows.length })} onPress={() => setAllDone(true)} /></View> : null}
                    </View>;
                }) : <>
                    {waiting.length > 0 ? <View style={phone ? styles.waitingPhone : styles.waiting}>{waiting.map((entry) => <View key={entry.change.key} style={phone ? null : styles.waitingCard}><WaitingTestCard {...partsOf(entry)} /></View>)}</View> : null}
                    {drafts.length > 0 ? <View style={styles.ready}>{drafts.map((entry) => <ReadyTestCard key={entry.change.key} {...partsOf(entry)} />)}</View> : null}
                    {running.map((entry) => <RunningTestCard key={entry.change.key} {...partsOf(entry)} nowMs={nowMs} />)}
                    {planned.length > 0 ? <View style={styles.ready}>{planned.map((entry) => <ReadyTestCard key={entry.change.key} {...partsOf(entry)} />)}</View> : null}
                    {done.length > 0 ? (
                        <View>
                            <View style={styles.doneHead} accessibilityRole="header"><Text variant="heading" emphasis="semiBold" style={styles.title}>{groupTitle('done')}</Text></View>
                            {done.map((entry, index) => <DoneTestRow key={entry.change.key} {...partsOf(entry)} phone={phone} first={index === 0} onTakeOut={removable?.has(entry.change.key) ? onTakeOut : undefined} />)}
                        </View>
                    ) : null}
                </>}
            </View></BareSectionContent></ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    list: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    manyList: { paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    group: { marginTop: theme.space.s2, marginBottom: theme.space.s32 },
    all: { flexDirection: 'row', marginTop: theme.space.s8 },
    ready: { gap: theme.space.s16 },
    waitingPhone: { gap: theme.space.s32 },
    waiting: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: theme.space.s32 },
    waitingCard: { width: 340, maxWidth: '100%' },
    doneHead: { marginBottom: theme.space.s2 },
    title: { color: theme.colors.text.primary, flexShrink: 1 },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
    groupHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s4 },
    waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
}));
