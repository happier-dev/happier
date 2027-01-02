import { createContext, useCallback, useContext, useMemo, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import {
    Action, applyCollectionConditionEdit, Badge, Button, Card, Collection, CollectionToolbar, conditionModelFromFilter,
    ContentInset, HAPPIER_PAGE_METRICS, HappierListOverflowFooter, Icon, Item, ItemGroup, leadHappierListRows, Menu, PageHeader, Row, Select, Stack, SurfaceState, Text, TextField,
    useCollectionConditionEditorLabels, useHappierCollection, usePluginHostApi, usePluginTheme, usePluginTranslation, useSurfaceContext,
    type CollectionAnatomy, type CollectionConditionValueCountRequest, type CollectionFilter,
    type CollectionRowActions, type MenuItem,
} from '@happier-dev/plugin-ui';
import { isPluginUiAccessDeniedCode, projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/actionSettlement';

import { AppFeaturePage } from './AppFeaturePage.js';
import type { AppFeature, AppMap } from './appMap.js';
import { featuresOf, type AppFeatureSay } from './appMapWords.js';
import { AppMapView, type AppMapRead } from './AppMapView.js';
import { QaViewSwitch, type QaView } from './QaViewSwitch.js';
import type { AppPictures } from './AppPicture.js';
import { hasCompleteProjectCatalog, qaCheckoutKey, qaCheckouts, type QaOverview, type QaProject, type QaVerdictRun } from './overview.js';
import { StatusMark } from './QaStatusMark.js';
import {
    compileQaTestMatch, countQaFilterValues, listQaFailures, listQaNeedsYou, listQaTests, qaEditFeatureHref, QA_FILTER_REGISTRY, QA_SAVED_GROUP, QA_STATUSES,
    type QaFilter, type QaOpen, type QaStatus, type QaTest,
} from './qaTests.js';
import { ageWords, consentWords, failureWords, nameOf, needsYouWords, savedLabel, resultWords, statusWord, testCount, unassignedResultWords, whereLabel, type QaTranslate } from './qaWords.js';

/** "Your app" beside the list of tests: the pages of one Project's app, and what the person can do with them. */
export type QaAppView = Readonly<{
    view: QaView;
    onViewChange: (view: QaView) => void;
    /** The Projects a map can be shown for, and the one that is. */
    projects: readonly QaProject[];
    project: QaProject;
    onProjectChange: (project: QaProject) => void;
    featureName?: string | undefined;
    onFeatureChange: (name: string | null) => void;
    /** The last pages that were read, joined with the tests of this page. Missing before the first ones, which are only read once somebody looks. */
    mapOf: ((tests: readonly QaTest[]) => AppMap) | undefined;
    read: AppMapRead;
    pictures: AppPictures;
    onRetry: () => void;
    /** Each one draws its control only when it is there. */
    onMakeMap?: () => void;
    onGoAgain?: () => void;
    onMakeTest?: (feature: AppFeature) => void | Promise<void>;
    onTryNow?: (feature: AppFeature) => void | Promise<void>;
}>;

export type QaOverviewPageProps = Readonly<{
    overview: QaOverview;
    /** The last page asked for didn't open. */
    openFailed: boolean;
    onOpenTest: (open: QaOpen) => void;
    onOpenRun: (run: QaVerdictRun) => void;
    /** Writes a new suite in that Project, or in the person's own Workflows. */
    onNewSuite: (project: QaProject | undefined) => void;
    onRetry: () => void;
    /** Opens a new Session with the person's sentence, in that Project's folder. */
    onTry: (sentence: string, project: QaProject | undefined) => Promise<void>;
    /** Absent while no Project has a folder its app could be described in. */
    app?: QaAppView;
}>;

/** The map is no list of tests, so the page's list stays empty behind it. */
const noTest = () => false;

type Grouping = 'project' | 'needsYou';

/** Menu rows beside the Projects, whose keys never look like these. */
const NEW_TEST = 'qa:new-test';
const SAVED_PLACE = 'qa:saved';

const TONE: Partial<Record<QaStatus, 'danger' | 'attention'>> = { failed: 'danger', waiting: 'attention', flaky: 'attention' };

const RowActionsContext = createContext<Readonly<{ t: QaTranslate; onOpenRun: QaOverviewPageProps['onOpenRun'] }> | null>(null);

function useQaRowActions(test: QaTest): CollectionRowActions {
    const context = useContext(RowActionsContext);
    const run = test.lastRun;
    const unassigned = test.unassignedResults;
    return useMemo(() => {
        if (context === null) return {};
        const results = [
            ...(run ? [{ id: 'result', label: context.t('plugins.qa.action.lastResult', 'Open last result'), run }] : []),
            ...(unassigned ?? []).map(({ suiteTitle, verdict }, index) => ({
                id: `suite-result-${index}`, label: unassignedResultWords(context.t, suiteTitle, verdict.outcome), run: verdict.run,
            })),
        ];
        return results.length === 0 ? {} : {
            secondaryActions: results.map(({ id, label }) => ({ id, label })),
            onSecondaryAction: id => {
                const selected = results.find(result => result.id === id);
                if (selected) context.onOpenRun(selected.run);
            },
        };
    }, [context, run, unassigned]);
}

/**
 * The person's own sentence in a card with its own controls. It starts nothing by itself: the Session opens with it, in
 * the chosen Project's folder, ready to send.
 */
function TrySomething({ projects, onTry, onCancel }: Readonly<{
    projects: readonly QaProject[]; onTry: QaOverviewPageProps['onTry']; onCancel?: () => void;
}>): ReactElement {
    const t = usePluginTranslation();
    const [sentence, setSentence] = useState('');
    const [chosen, setChosen] = useState<string | null>(null);
    // Only a Project with a folder on a computer can be where the Session starts.
    const places = projects.filter(project => project.target !== undefined);
    const place = places.find(project => project.key === chosen) ?? places[0];
    const ready = sentence.trim().length > 0;
    return (
        <View style={{ maxWidth: HAPPIER_PAGE_METRICS.columnMaxWidthPx.reading, paddingTop: HAPPIER_PAGE_METRICS.sectionGapPx }} testID="qa.try">
            <ContentInset>
                <Stack gap="small">
                    <Text variant="heading" value={t('plugins.qa.try.title', 'What should always work?')} />
                    <Card>
                        <Stack gap="small">
                            <TextField
                                label={t('plugins.qa.try.title', 'What should always work?')} presentation="document" minLines={2}
                                placeholder={t('plugins.qa.try.placeholder', 'Renaming a saved filter keeps its results')}
                                value={sentence} onChange={setSentence} multiline autoFocus={onCancel !== undefined} testID="qa.try.sentence"
                            />
                            <Row gap="small" align="center">
                                <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                                    {place ? <Select presentation="chip" label={t('plugins.qa.filter.project', 'Project')} testID="qa.try.project"
                                        options={places.map(({ key, label }) => ({ value: key, label, icon: 'folder' as const }))}
                                        value={place.key} onChange={value => setChosen(String(value))} /> : null}
                                </View>
                                {onCancel ? <Button title={t('plugins.qa.try.cancel', 'Cancel')} variant="plain" onPress={onCancel} testID="qa.try.cancel" /> : null}
                                <Button title={t('plugins.qa.try.action', 'Try it')} disabled={!ready} testID="qa.try.start"
                                    onPress={() => ready ? onTry(sentence.trim(), place) : undefined} />
                            </Row>
                        </Stack>
                    </Card>
                    <Text variant="meta" tone="secondary" value={t('plugins.qa.try.description',
                        'Opens a new Session with your words. An agent tries it once while you watch, then saves the steps as a test.')} />
                </Stack>
            </ContentInset>
        </View>
    );
}

function waitingWords(t: QaTranslate, { needsYou, lastRun, status }: QaTest): string {
    if (needsYou && needsYou.count > 1) return t('plugins.qa.needs.many', '{count} Runs need you', { count: needsYou.count });
    if (needsYou && needsYou.runId !== lastRun?.runId) return t('plugins.qa.needs.earlier', 'An earlier Run needs you');
    return status === 'waiting' ? t('plugins.qa.needs.waiting', 'A step waits for your answer') : t('plugins.qa.needs.run', 'Its Run needs you');
}

/** What waits for the person, then what didn't pass, each problem once. */
function NeedsYou({ waiting, red, readDone, phone, onOpenRun }: Readonly<{
    waiting: readonly QaTest[]; red: ReturnType<typeof listQaNeedsYou>; readDone: boolean; phone: boolean; onOpenRun: QaOverviewPageProps['onOpenRun'];
}>): ReactElement {
    const t = usePluginTranslation();
    const theme = usePluginTheme();
    const [expanded, setExpanded] = useState(false);
    const open = t('plugins.qa.needs.open', 'Open result');
    const all = [
        ...waiting.map(test => ({ id: `waiting.${test.key}`, status: 'waiting' as QaStatus, title: nameOf(t, test), reason: waitingWords(t, test),
            where: whereLabel(t, test), action: open, run: test.needsYou! as QaVerdictRun })),
        ...red.rows.map(row => ({ id: `needsYou.${row.key}`, status: row.outcome as QaStatus, ...needsYouWords(t, row),
            where: row.project ? [row.project.label, row.project.branch].filter(Boolean).join(' · ') : savedLabel(t), action: row.missingControl ? t('plugins.qa.needs.repair', 'Find a repair') : open, run: row.runs[0]! })),
    ];
    const { rows, hidden } = leadHappierListRows(all, expanded);
    const title = t('plugins.qa.needs.title', 'Needs you');
    return (
        <Stack gap="small">
            {all.length === 0 ? null : <ItemGroup title={title} {...(red.complete ? { count: all.length } : {})} surface="sheet" testID="qa.needsYou">
                {rows.map(row => (
                    <Item key={row.id} testID={`qa.${row.id}`} title={row.title} titleNumberOfLines={1}
                        // One line at every width, so what went wrong comes first and the place is what gets cut.
                        subtitle={`${row.reason} · ${row.where}`} subtitleNumberOfLines={1}
                        icon={<StatusMark status={row.status} />}
                        // On a phone the whole row opens the result, so its words keep the width a button would take.
                        {...(phone ? { onPress: () => onOpenRun(row.run), showChevron: true } : { showChevron: false,
                            accessory: <Button size="small" variant="secondary" title={row.action}
                                accessibilityLabel={`${row.action}: ${row.title}`} onPress={() => onOpenRun(row.run)} /> })}
                    />
                ))}
            </ItemGroup>}
            <ContentInset>
                <HappierListOverflowFooter theme={theme} label={title} total={all.length} hidden={hidden} expanded={expanded}
                    onToggle={() => setExpanded(value => !value)} complete={red.complete} testID="qa.needsYou.more"
                    unlisted={red.complete || !readDone ? null : all.length > 0 ? t('plugins.qa.needs.incomplete', 'More tests may need you.')
                        : t('plugins.qa.needs.incompleteAlone', 'Not every result was read, so a test may need you.')}
                    labels={{ showAll: t('plugins.qa.needs.showAll', 'Show all'), showAvailable: t('plugins.qa.needs.showAvailable', 'Show all so far'),
                        showLess: t('plugins.qa.needs.showLess', 'Show less') }} />
            </ContentInset>
        </Stack>
    );
}

/** A Project whose tests couldn't be read, with the host's own reason. Reading again can't help where the person has no access. */
function ProjectReadFailure({ project, error, onRetry }: Readonly<{ project: QaProject; error: unknown; onRetry: () => void }>): ReactElement {
    const t = usePluginTranslation();
    const execution = useMemo(() => projectPluginActionRejectionV1(error, t), [error, t]);
    const title = t('plugins.qa.failed.project', 'The tests in {project} couldn’t be read.', { project: project.label });
    const testID = `qa.notice.${qaCheckoutKey(project)}`;
    const label = t('plugins.qa.action.retry', 'Try again');
    // While the page's own connection is being replaced the host has no reason to give.
    return execution.status === 'error' || execution.status === 'outcomeUnknown'
        ? <Action.Failure execution={execution} title={title} testID={testID}
            {...(isPluginUiAccessDeniedCode(execution.code) ? {} : { onRetry, retryLabel: label })} />
        : <SurfaceState kind="error" size="line" title={title} testID={testID} action={{ label, onPress: onRetry }} />;
}

/** Which Project couldn't be read, or only in part. Its tests are missing below, so the page says it in words. */
function ReadNotices({ overview, onRetry }: Readonly<{ overview: QaOverview; onRetry: () => void }>): ReactElement | null {
    const t = usePluginTranslation();
    const retry = { label: t('plugins.qa.action.retry', 'Try again'), onPress: onRetry };
    const notices: ReactNode[] = [];
    const say = (key: string, title: string, failed: boolean) => notices.push(
        <SurfaceState key={key} kind={failed ? 'error' : 'warning'} size="line" title={title} testID={`qa.notice.${key}`}
            {...(failed ? { action: retry } : {})} />);
    if (overview.library?.error !== undefined) say('library', t('plugins.qa.failed.library', 'The tests in your Workflows couldn’t be read.'), true);
    else if (overview.library?.value?.runSummariesError !== undefined) say('results', t('plugins.qa.failed.results', 'The last results couldn’t be read.'), true);
    if (overview.projects?.error !== undefined) say('projects', t('plugins.qa.failed.projects', 'Your projects couldn’t be read.'), true);
    else if (overview.projects && !hasCompleteProjectCatalog(overview)) {
        say('projects', t('plugins.qa.failed.projectsPartial', 'Some projects aren’t shown here.'), false);
    }
    for (const project of qaCheckouts(overview)) {
        const key = qaCheckoutKey(project);
        const { label, offline, target } = project;
        const tests = overview.tests.get(key);
        if (target === undefined) say(key, t('plugins.qa.failed.noComputer', 'The tests in {project} can’t be shown, because no computer has its folder.', { project: label }), false);
        else if (tests?.error !== undefined && offline) say(key,
            t('plugins.qa.failed.offline', 'The tests in {project} can’t be shown while its computer is offline.', { project: label }), true);
        else if (tests?.error !== undefined) notices.push(<ProjectReadFailure key={key} project={project} error={tests.error} onRetry={onRetry} />);
        else if (tests?.value?.requestedBranchUnavailable) say(key,
            t('plugins.qa.failed.branch', 'The selected branch couldn’t be read.'), false);
        else if (tests?.value?.truncated) say(key, t('plugins.qa.failed.truncated', '{project} has more Workflow files than are shown here.', { project: label }), false);
        else if (tests?.value?.issues.length) say(key, tests.value.issues.length === 1
            ? t('plugins.qa.failed.file', '1 Workflow file in {project} couldn’t be read.', { project: label })
            : t('plugins.qa.failed.files', '{count} Workflow files in {project} couldn’t be read.', { project: label, count: tests.value.issues.length }), false);
    }
    return notices.length === 0 ? null : <ContentInset><Stack gap="xsmall">{notices}</Stack></ContentInset>;
}

/** Whether some of a Project's tests couldn't be read, so what stands behind its features may still change. */
export function testsPartialIn(overview: QaOverview, project: QaProject): boolean {
    const tests = overview.tests.get(qaCheckoutKey(project));
    return !hasCompleteProjectCatalog(overview) || tests?.error !== undefined
        || tests?.value?.requestedBranchUnavailable === true || tests?.value?.truncated === true || (tests?.value?.issues.length ?? 0) > 0;
}

/** Every result of this Project's tests was read, those of saved suites that run them included. */
function resultsCompleteIn(overview: QaOverview, project: QaProject): boolean {
    return overview.library?.value?.verdicts.complete === true
        && overview.repositoryVerdicts?.get(qaCheckoutKey(project))?.complete === true;
}

export function QaOverviewPage(props: QaOverviewPageProps): ReactElement {
    const t = usePluginTranslation();
    const { locale, accountScope } = useSurfaceContext();
    const hostApi = usePluginHostApi();
    const { overview, onOpenTest, onOpenRun, app } = props;
    const inApp = app?.view === 'app';
    // The same width at which the list's toolbar folds.
    const phone = useWindowDimensions().width < HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx;
    // Read once per mount: the list is not a clock.
    const [now] = useState(() => Date.now());
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<QaFilter>({});
    const [grouping, setGrouping] = useState<Grouping>('project');
    const [adding, setAdding] = useState(false);
    const [choosingSuite, setChoosingSuite] = useState(false);
    const [valuePicker, setValuePicker] = useState<CollectionConditionValueCountRequest | null>(null);

    // What is chosen on the map stays while one of its features is open.
    /** The feature whose editor didn't open. */
    const [editFailed, setEditFailed] = useState<string>();
    const [appQuery, setAppQuery] = useState('');
    const [only, setOnly] = useState<AppFeatureSay | null>(null);
    const returnTo = useRef<{ projectKey: string; name: string } | undefined>(undefined);

    const tests = useMemo(() => listQaTests(overview), [overview]);
    const mapOf = app?.mapOf;
    const map = useMemo(() => mapOf?.(tests), [mapOf, tests]);
    const feature = inApp && map ? featuresOf(map).find(({ page }) => page.name === app?.featureName) : undefined;
    useEffect(() => {
        if (feature) returnTo.current = { projectKey: feature.project.key, name: feature.page.name };
        else if (!inApp) returnTo.current = undefined;
    }, [feature, inApp]);
    const red = useMemo(() => listQaNeedsYou(overview, tests), [overview, tests]);
    const projects = overview.projects?.value;
    const settled = overview.library !== undefined && overview.projects !== undefined
        && qaCheckouts(overview).every(project => overview.tests.has(qaCheckoutKey(project)));
    const complete = settled && overview.library?.error === undefined && hasCompleteProjectCatalog(overview)
        && qaCheckouts(overview).every(project => overview.tests.get(qaCheckoutKey(project))?.error === undefined);
    const loading = !settled && tests.length === 0;
    const empty = settled && tests.length === 0;

    const labels = useCollectionConditionEditorLabels();
    const matches = useMemo(() => compileQaTestMatch(query, filter), [filter, query]);
    const shown = useMemo(() => tests.filter(matches).length, [matches, tests]);
    const conditions = useMemo<CollectionFilter>(() => {
        return {
            labels,
            model: conditionModelFromFilter(QA_FILTER_REGISTRY, filter, {
                fields: {
                    project: { label: t('plugins.qa.filter.project', 'Project'), icon: 'folder', valueOptions: [
                        ...(projects ?? []).map(({ key, label }) => ({ value: key, label })),
                        { value: QA_SAVED_GROUP, label: savedLabel(t) },
                    ] },
                    status: { label: t('plugins.qa.filter.status', 'Status'), icon: 'pulse',
                        valueOptions: QA_STATUSES.map(value => ({ value, label: statusWord(t, value) })) },
                    purpose: { label: t('plugins.qa.filter.kind', 'Kind'), icon: 'grid', valueOptions: [
                        { value: 'test', label: t('plugins.qa.kind.test', 'Test') }, { value: 'suite', label: t('plugins.qa.kind.suite', 'Suite') },
                    ] },
                },
                valueCounts: countQaFilterValues(tests, valuePicker),
            }),
            onChange: edit => setFilter(current => applyCollectionConditionEdit(QA_FILTER_REGISTRY, current, edit)),
            onValuePickerChange: setValuePicker,
            doneLabel: shown === 1 ? t('plugins.qa.filter.showOne', 'Show 1 test') : t('plugins.qa.filter.show', 'Show {count} tests', { count: shown }),
            testID: 'qa.filter',
        };
    }, [filter, labels, projects, shown, t, tests, valuePicker]);

    // A status is a question across Projects: its answer is one flat list that names the Project in each row.
    const flat = filter.status !== undefined;
    const byProject = !flat && grouping === 'project';
    const groups = useMemo(() => {
        if (flat) return undefined;
        const redKeys = new Set(red.rows.flatMap(row => row.tests.map(test => test.key)));
        const failures = listQaFailures(tests);
        const failedIn = (group: string) => {
            const failed = failures.filter(test => (test.project?.key ?? QA_SAVED_GROUP) === group).length;
            return failed === 0 ? {} : { description: t('plugins.qa.group.failed', '{count} didn’t pass', { count: failed }), descriptionTone: 'danger' as const };
        };
        return grouping === 'project' ? {
            axis: [
                ...(projects ?? []).map(({ key, label }) => ({ key, title: label, ...failedIn(key) })),
                { key: QA_SAVED_GROUP, title: savedLabel(t), ...failedIn(QA_SAVED_GROUP) },
            ],
            groupOf: (test: QaTest) => test.project?.key ?? QA_SAVED_GROUP,
        } : {
            axis: [
                { key: 'needsYou', title: t('plugins.qa.needs.title', 'Needs you') },
                { key: 'rest', title: t('plugins.qa.group.rest', 'Everything else') },
            ],
            groupOf: (test: QaTest) => test.needsYou || redKeys.has(test.key) ? 'needsYou' : 'rest',
        };
    }, [flat, grouping, projects, red, t, tests]);

    const byKey = useMemo(() => new Map(tests.map(test => [test.key, test])), [tests]);
    const model = useHappierCollection({
        items: tests,
        keyOf: test => test.key,
        filter: inApp ? noTest : matches,
        ...(groups ? { groups } : {}),
        openKey: null,
        onOpenChange: useCallback((key: string | null) => {
            const test = key === null ? undefined : byKey.get(key);
            if (test?.open) onOpenTest(test.open);
        }, [byKey, onOpenTest]),
    });

    const anatomy = useMemo<CollectionAnatomy<QaTest>>(() => {
        const related = (test: QaTest) => test.unassignedResults?.map(({ suiteTitle, verdict }) =>
            unassignedResultWords(t, suiteTitle, verdict.outcome)).join(' · ');
        const note = (test: QaTest) => [consentWords(t, test), related(test)].filter(Boolean).join(' · ') || null;
        const unknownResult = red.complete ? t('plugins.qa.status.unknown', 'No result here yet') : null;
        const word = (test: QaTest) => test.status === undefined ? note(test) ?? unknownResult : resultWords(t, test);
        const toned = (test: QaTest, value: string | null) => value === null ? null : <Text variant="meta" numberOfLines={1} value={value}
            tone={test.status === undefined || test.status === 'not_run' ? 'muted' : TONE[test.status] ?? 'secondary'} />;
        const failureLine = (test: QaTest) => toned(test, [word(test), related(test)].filter(Boolean).join(' · '));
        // A wide row has the note under the name, so its column says only what is known about the result.
        const result = (test: QaTest) => toned(test, test.status === undefined ? unknownResult : statusWord(t, test.status));
        const age = (test: QaTest) => test.lastRun ? ageWords(t, test.lastRun.at, now, locale) : null;
        const under = (test: QaTest) => [byProject ? null : whereLabel(t, test), note(test)].filter(Boolean).join(' · ') || null;
        return {
            glyph: test => <StatusMark status={test.status} />,
            title: test => nameOf(t, test),
            titleSuffix: test => test.purpose === 'suite' ? <Badge>{t('plugins.qa.kind.suite', 'Suite')}</Badge> : null,
            titleSuffixOnTitleLine: () => true,
            // On a phone the state leads the second line; the table says it in its own column. What went wrong is a
            // sentence, not a word that stays whole, so it is the line itself and ends in an ellipsis.
            bylineLead: test => failureWords(t, test) === null && (test.status !== undefined || !test.unassignedResults)
                ? toned(test, word(test)) : null,
            byline: test => failureWords(t, test) !== null ? failureLine(test) : [byProject ? null : whereLabel(t, test), (test.status !== undefined || test.unassignedResults) ? note(test) : null].filter(Boolean).join(' · ') || null,
            fields: [
                { key: 'runBy', title: t('plugins.qa.column.runBy', 'Run by'), minWidth: 200, priority: 1,
                    render: test => test.runBy.length === 0 ? null
                        : <Text variant="meta" tone="secondary" numberOfLines={2} value={test.runBy.join(', ')} /> },
                { key: 'result', title: t('plugins.qa.column.result', 'Last result'), minWidth: 160, priority: 4, render: result },
            ],
            // The table's last column; on a phone the end of the name's line.
            titleMeta: age,
            // A wide row holds the name and, under it, what a person has to know about it.
            titleCell: { render: test => (
                <View style={{ minHeight: HAPPIER_PAGE_METRICS.rowMinHeightPx, justifyContent: 'center' }}>
                    <Row gap="small" align="center">
                        <Text variant="label" numberOfLines={1} value={nameOf(t, test)} />
                        {test.purpose === 'suite' ? <Badge>{t('plugins.qa.kind.suite', 'Suite')}</Badge> : null}
                    </Row>
                    {failureWords(t, test) !== null ? failureLine(test)
                        : under(test) === null ? null : <Text variant="meta" tone="secondary" numberOfLines={1} value={under(test)!} />}
                </View>
            ) },
            accessibilityLabel: test => [
                nameOf(t, test), test.purpose === 'suite' ? t('plugins.qa.kind.suite', 'Suite') : null, whereLabel(t, test), word(test), test.status === undefined ? null : note(test),
            ].filter(Boolean).join(', '),
            testID: test => `qa.test.${test.key}`,
            tableRowHeight: 'content',
            columnTitles: {
                title: t('plugins.qa.column.test', 'Test'),
                titleMeta: t('plugins.qa.column.lastRun', 'Last run'),
            },
        };
    }, [byProject, locale, now, red.complete, t]);

    const groupingOptions = [
        { value: 'project', label: t('plugins.qa.group.byProject', 'By project') },
        { value: 'needsYou', label: t('plugins.qa.group.needsYouFirst', 'Needs you first') },
    ];
    const chooseGrouping = (value: string) => setGrouping(value === 'needsYou' ? 'needsYou' : 'project');
    const rowActions = useMemo(() => ({ t, onOpenRun }), [onOpenRun, t]);
    const withTests = new Set(tests.flatMap(test => test.project ? [test.project.key] : [])).size;
    const waiting = tests.filter(test => test.needsYou);
    const readDone = overview.library !== undefined && overview.reading !== true;
    // Grouped by it, the list itself starts with them.
    const needsYou = (flat || grouping !== 'needsYou') && !empty && (waiting.length + red.rows.length > 0 || readDone && !red.complete);
    const narrowed = query.trim() !== '' || conditions.model.rows.length > 0;
    const composer = empty || adding
        ? <TrySomething projects={projects ?? []} onTry={props.onTry} {...(empty ? {} : { onCancel: () => setAdding(false) })} /> : null;

    const newTest = t('plugins.qa.action.new', 'New test');
    const newSuite = t('plugins.qa.action.newSuite', 'New suite');
    // A suite lives in one place, so the person says which. Its file can only be written where a computer answers.
    const suitePlaces: readonly MenuItem[] = [
        ...(projects ?? []).filter(project => project.target !== undefined && !project.offline)
            .map(({ key, label }) => ({ id: key, label, icon: 'folder' as const })),
        { id: SAVED_PLACE, label: savedLabel(t), icon: 'workflow' },
    ];
    const startSuite = (id: string) => props.onNewSuite(projects?.find(project => project.key === id));

    const openFailed = props.openFailed || (editFailed !== undefined && editFailed === app?.featureName) ? <ContentInset><SurfaceState kind="error" size="line" accessibilitySemantics="alert"
        title={t('plugins.qa.failed.open', 'That page didn’t open. Try it again.')} testID="qa.openFailed" /></ContentInset> : null;
    const clock = { now, locale };
    // Its page is written on the Project's computer, so without that one there is nothing to open.
    const editIn = app?.project.target !== undefined && !app.project.offline ? accountScope?.serverId : undefined;
    const editFeature = async ({ page }: AppFeature) => {
        if (!app || !editIn) return;
        setEditFailed(undefined);
        try {
            await hostApi.executeAction('workspace.tabs.open', { href: qaEditFeatureHref(app.project.workspaceId, page.name, editIn) });
        } catch {
            setEditFailed(page.name);
        }
    };
    if (feature && app) return <AppFeaturePage key={feature.page.name} notice={openFailed} feature={feature} pictures={app.pictures} clock={clock} phone={phone}
        onBack={() => app.onFeatureChange(null)} onOpenTest={onOpenTest} onOpenRun={onOpenRun}
        {...(app.onMakeTest ? { onMakeTest: app.onMakeTest } : {})} {...(app.onTryNow ? { onTryNow: app.onTryNow } : {})}
        {...(editIn ? { onEdit: editFeature } : {})} />;
    const yourApp = t('plugins.qa.map.app', 'Your app');
    const searchApp = t('plugins.qa.map.search', 'Search your app');
    const showView = (view: QaView) => app?.onViewChange(view);
    const chooseProject = (project: QaProject) => { setAppQuery(''); setOnly(null); returnTo.current = undefined; app?.onProjectChange(project); };

    return (
        <RowActionsContext.Provider value={rowActions}>
            <Collection
                testID="qa.overview"
                model={model}
                anatomy={anatomy}
                accessibilityLabel={inApp ? yourApp : t('plugins.qa.tests', 'Tests')}
                title={inApp ? yourApp : t('plugins.qa.tests', 'Tests')}
                titleKind="section"
                presentation="table"
                detail="none"
                scroll="page"
                pageColumn={empty && !app ? 'reading' : 'dashboard'}
                minListWidth={420}
                minDetailWidth={320}
                preferredListRatio={1}
                loading={loading && !inApp}
                useRowActions={useQaRowActions}
                search={inApp ? { label: searchApp, placeholder: searchApp, value: appQuery, onValueChange: setAppQuery, testID: 'qa.map.search' } : {
                    label: t('plugins.qa.search', 'Search tests'), placeholder: t('plugins.qa.search', 'Search tests'),
                    value: query, onValueChange: setQuery, conditions, testID: 'qa.search',
                }}
                header={slots => (
                    <Stack gap="large">
                        <PageHeader
                            title={t('plugins.qa.overview', 'Overview')}
                            count={[...testCount(t, tests), ...(withTests === 0 ? [] : [withTests === 1
                                ? t('plugins.qa.count.project', '1 project') : t('plugins.qa.count.projects', '{count} projects', { count: withTests })])]}
                            countPending={loading}
                            {...(composer || loading || phone ? {} : { actions: <Row gap="small" align="center">
                                <Menu open={choosingSuite} onOpenChange={setChoosingSuite} trigger={newSuite} triggerAccessibilityLabel={newSuite}
                                    triggerAppearance="control" triggerSize="normal" items={suitePlaces} onSelect={startSuite} testID="qa.newSuite" />
                                <Button icon={<Icon name="add" size="small" />} title={newTest} onPress={() => { showView('tests'); setAdding(true); }} testID="qa.new" />
                            </Row> })}
                        />
                        {openFailed}
                        {app ? <QaViewSwitch app={app} map={map} slots={inApp ? slots : undefined} onViewChange={showView} onProjectChange={chooseProject} /> : null}
                        {inApp ? null : <ReadNotices overview={overview} onRetry={props.onRetry} />}
                        {inApp ? null : composer}
                        {needsYou && !inApp ? <NeedsYou waiting={waiting} red={red} readDone={readDone} phone={phone} onOpenRun={onOpenRun} /> : null}
                        {empty || inApp ? null : <Stack style={{ paddingTop: !needsYou && composer === null ? 0 : HAPPIER_PAGE_METRICS.sectionGapPx - HAPPIER_PAGE_METRICS.sectionHeaderGapPx }}><ContentInset>
                            <CollectionToolbar slots={slots} sectionSwitch={<Row gap="small" align="center" style={{ flexGrow: 1 }}>
                                {slots.title}{loading ? null : <Text variant="heading" tone="secondary" value={String(shown)} />}
                            </Row>}
                            {...(phone && !adding && !loading ? { primary: { label: newTest, testID: 'qa.new', menu: {
                                items: [{ id: NEW_TEST, label: newTest, icon: 'add' }],
                                groups: [{ id: 'suite', accessibilityLabel: newSuite, showLabel: true, items: suitePlaces }],
                                onSelect: id => id === NEW_TEST ? setAdding(true) : startSuite(id),
                            } } } : {})}
                            {...(flat ? {} : { views: { label: t('plugins.qa.group.label', 'Group'), value: grouping, options: groupingOptions, onChange: chooseGrouping } })}
                            refine={{ label: conditions.labels.title, activeCount: conditions.model.rows.length, conditions }} />
                        </ContentInset></Stack>}
                    </Stack>
                )}
                empty={app && inApp ? (
                    <AppMapView map={map} read={app.read} project={app.project.label} pictures={app.pictures} clock={clock} phone={phone}
                        testsPartial={testsPartialIn(overview, app.project)} resultsComplete={resultsCompleteIn(overview, app.project)} reading={!readDone} query={appQuery} only={only} onOnly={setOnly} returnTo={returnTo.current?.projectKey === app.project.key ? returnTo.current.name : undefined}
                        onShowAll={() => { setAppQuery(''); setOnly(null); }} onOpen={({ page }) => app.onFeatureChange(page.name)} onRetry={app.onRetry}
                        {...(app.onMakeMap ? { onMakeMap: app.onMakeMap } : {})} {...(app.onGoAgain ? { onGoAgain: app.onGoAgain } : {})} />
                ) : empty ? null : (
                    <SurfaceState kind="empty" placement="start" testID="qa.noMatch"
                        title={t('plugins.qa.noMatch', 'No tests match')}
                        description={complete ? t('plugins.qa.noMatch.description', 'Change the search or the filters to see more.')
                            : t('plugins.qa.noMatch.partial', 'Some tests haven’t been read, so they may be missing here.')}
                        {...(narrowed ? { action: { label: t('plugins.qa.noMatch.clear', 'Show all tests'), testID: 'qa.noMatch.clear',
                            onPress: () => { setQuery(''); setFilter({}); } } } : {})} />
                )}
            />
        </RowActionsContext.Provider>
    );
}
