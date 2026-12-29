import { createContext, useCallback, useContext, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import {
    applyCollectionConditionEdit, Badge, Button, CheckStatusGlyph, Collection, CollectionToolbar, conditionModelFromFilter,
    ContentInset, HAPPIER_PAGE_METRICS, Icon, Item, ItemGroup, PageHeader, Row, Stack, SurfaceState, TaskStatusGlyph, Text, TextField,
    useCollectionConditionEditorLabels, useHappierCollection, usePluginTranslation, useSurfaceContext,
    type CheckStatusKind, type CollectionAnatomy, type CollectionConditionValueCountRequest, type CollectionFilter,
    type CollectionRowActions,
} from '@happier-dev/plugin-ui';

import type { QaOverview } from './overview.js';
import {
    compileQaTestMatch, countQaFilterValues, listQaTests, QA_FILTER_REGISTRY, QA_SAVED_GROUP, QA_STATUSES,
    type QaFilter, type QaOpen, type QaStatus, type QaTest,
} from './qaTests.js';
import { ageWords, consentWords, nameOf, savedLabel, statusWord, testCount, whereLabel, type QaTranslate } from './qaWords.js';

export type QaOverviewPageProps = Readonly<{
    overview: QaOverview;
    /** The last page asked for didn't open. */
    openFailed: boolean;
    onOpenTest: (open: QaOpen) => void;
    onOpenRun: (runId: string) => void;
    onRetry: () => void;
    /** Opens a new Session with the person's sentence. */
    onTry: (sentence: string) => Promise<void>;
}>;

type Grouping = 'project' | 'needsYou';

const GLYPH: Readonly<Record<Exclude<QaStatus, 'not_set_up' | 'flaky'>, CheckStatusKind>> = {
    waiting: 'waiting', failed: 'failed', running: 'running', stopped: 'cancelled', passed: 'passed', skipped: 'skipped', not_run: 'unknown',
};
const TONE: Partial<Record<QaStatus, 'danger' | 'attention'>> = { failed: 'danger', waiting: 'attention', flaky: 'attention' };

/** The word beside it says the same, so the mark stays silent for a screen reader. */
function StatusMark({ status }: Readonly<{ status?: QaStatus }>): ReactElement {
    if (status === 'not_set_up') return <TaskStatusGlyph category="backlog" />;
    if (status === 'flaky') return <Icon name="warning" size="small" tone="attention" />;
    return <CheckStatusGlyph status={status === undefined ? 'unknown' : GLYPH[status]} />;
}

const RowActionsContext = createContext<Readonly<{ t: QaTranslate; onOpenRun: (runId: string) => void }> | null>(null);

function useQaRowActions(test: QaTest): CollectionRowActions {
    const context = useContext(RowActionsContext);
    const runId = test.lastRun?.runId;
    return useMemo(() => runId === undefined || context === null ? {} : {
        secondaryActions: [{ id: 'result', label: context.t('plugins.qa.action.lastResult', 'Open last result') }],
        onSecondaryAction: () => context.onOpenRun(runId),
    }, [context, runId]);
}

/** The person's own sentence. It starts nothing by itself: the Session opens with it, ready to send. */
function TrySomething({ onTry, onCancel }: Readonly<{ onTry: (sentence: string) => Promise<void>; onCancel?: () => void }>): ReactElement {
    const t = usePluginTranslation();
    const [sentence, setSentence] = useState('');
    const ready = sentence.trim().length > 0;
    const submit = () => ready ? onTry(sentence.trim()) : undefined;
    return (
        <ContentInset>
            <View style={{ maxWidth: HAPPIER_PAGE_METRICS.columnMaxWidthPx.reading }} testID="qa.try">
                <Stack gap="small">
                    <Text variant="heading" value={t('plugins.qa.try.title', 'What should always work?')} />
                    <TextField
                        label={t('plugins.qa.try.title', 'What should always work?')} presentation="field"
                        placeholder={t('plugins.qa.try.placeholder', 'Renaming a saved filter keeps its results')}
                        value={sentence} onChange={setSentence} multiline autoFocus={onCancel !== undefined} testID="qa.try.sentence"
                    />
                    <Text variant="meta" tone="secondary" value={t('plugins.qa.try.description',
                        'Opens a new Session with your words. An agent tries it once while you watch, then saves the steps as a test.')} />
                    <Row gap="small" align="center" justify="flex-end">
                        {onCancel ? <Button title={t('plugins.qa.try.cancel', 'Cancel')} variant="plain" onPress={onCancel} testID="qa.try.cancel" /> : null}
                        <Button title={t('plugins.qa.try.action', 'Try it')} disabled={!ready} onPress={submit} testID="qa.try.start" />
                    </Row>
                </Stack>
            </View>
        </ContentInset>
    );
}

function needsYouWords(t: QaTranslate, test: QaTest): string {
    const { needsYou, lastRun, status } = test;
    if (needsYou && needsYou.count > 1) return t('plugins.qa.needs.many', '{count} Runs need you', { count: needsYou.count });
    if (needsYou && needsYou.runId !== lastRun?.runId) return t('plugins.qa.needs.earlier', 'An earlier Run needs you');
    return status === 'waiting' ? t('plugins.qa.needs.waiting', 'A step waits for your answer')
        : status === undefined ? t('plugins.qa.needs.run', 'Its Run needs you') : statusWord(t, status);
}

function NeedsYou({ tests, phone, onOpenRun }: Readonly<{
    tests: readonly QaTest[]; phone: boolean; onOpenRun: (runId: string) => void;
}>): ReactElement | null {
    const t = usePluginTranslation();
    if (tests.length === 0) return null;
    return (
        <ItemGroup title={t('plugins.qa.needs.title', 'Needs you')} testID="qa.needsYou">
            {tests.map(test => {
                const open = () => onOpenRun(test.needsYou!.runId);
                return (
                    <Item key={test.key} testID={`qa.needsYou.${test.key}`} title={nameOf(t, test)}
                        subtitle={`${whereLabel(t, test)} · ${needsYouWords(t, test)}`}
                        icon={<StatusMark status={test.status} />}
                        // On a phone the whole row opens the result, so its words keep the width a button would take.
                        {...(phone ? { onPress: open, showChevron: true } : { showChevron: false,
                            accessory: <Button size="small" variant="secondary" title={t('plugins.qa.needs.open', 'Open result')}
                                accessibilityLabel={t('plugins.qa.needs.openNamed', 'Open the result of {name}', { name: nameOf(t, test) })} onPress={open} /> })}
                    />
                );
            })}
        </ItemGroup>
    );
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
    for (const { key, label, target } of overview.projects?.value ?? []) {
        const tests = overview.tests.get(key);
        if (target === undefined) say(key, t('plugins.qa.failed.noComputer', 'The tests in {project} can’t be shown, because no computer has its folder.', { project: label }), false);
        else if (tests?.error !== undefined) say(key, t('plugins.qa.failed.project', 'The tests in {project} couldn’t be read. Its computer may be offline.', { project: label }), true);
        else if (tests?.value?.truncated) say(key, t('plugins.qa.failed.truncated', '{project} has more Workflow files than are shown here.', { project: label }), false);
        else if (tests?.value?.issues.length) say(key, tests.value.issues.length === 1
            ? t('plugins.qa.failed.file', '1 Workflow file in {project} couldn’t be read.', { project: label })
            : t('plugins.qa.failed.files', '{count} Workflow files in {project} couldn’t be read.', { project: label, count: tests.value.issues.length }), false);
    }
    return notices.length === 0 ? null : <ContentInset><Stack gap="xsmall">{notices}</Stack></ContentInset>;
}

export function QaOverviewPage(props: QaOverviewPageProps): ReactElement {
    const t = usePluginTranslation();
    const { locale } = useSurfaceContext();
    const { overview, onOpenTest, onOpenRun } = props;
    // The same width at which the list's toolbar folds.
    const phone = useWindowDimensions().width < HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx;
    // Read once per mount: the list is not a clock.
    const [now] = useState(() => Date.now());
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<QaFilter>({});
    const [grouping, setGrouping] = useState<Grouping>('project');
    const [adding, setAdding] = useState(false);
    const [valuePicker, setValuePicker] = useState<CollectionConditionValueCountRequest | null>(null);

    const tests = useMemo(() => listQaTests(overview), [overview]);
    const projects = overview.projects?.value;
    const settled = overview.library !== undefined && overview.projects !== undefined
        && (projects ?? []).every(project => overview.tests.has(project.key));
    const complete = settled && overview.library?.error === undefined && overview.projects?.error === undefined
        && (projects ?? []).every(project => overview.tests.get(project.key)?.error === undefined);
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
        const failedIn = (group: string) => {
            const failed = tests.filter(test => (test.project?.key ?? QA_SAVED_GROUP) === group && test.status === 'failed').length;
            return failed === 0 ? {} : { description: t('plugins.qa.group.failed', '{count} didn’t pass', { count: failed }) };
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
            groupOf: (test: QaTest) => test.needsYou ? 'needsYou' : 'rest',
        };
    }, [flat, grouping, projects, t, tests]);

    const byKey = useMemo(() => new Map(tests.map(test => [test.key, test])), [tests]);
    const model = useHappierCollection({
        items: tests,
        keyOf: test => test.key,
        filter: matches,
        ...(groups ? { groups } : {}),
        openKey: null,
        onOpenChange: useCallback((key: string | null) => {
            const test = key === null ? undefined : byKey.get(key);
            if (test?.open) onOpenTest(test.open);
        }, [byKey, onOpenTest]),
    });

    const anatomy = useMemo<CollectionAnatomy<QaTest>>(() => {
        const note = (test: QaTest) => consentWords(t, test);
        const word = (test: QaTest) => test.status === undefined ? note(test) ?? t('plugins.qa.status.unknown', 'No result here yet') : statusWord(t, test.status);
        const toned = (test: QaTest) => <Text variant="meta" numberOfLines={1} value={word(test)}
            tone={test.status === undefined || test.status === 'not_run' ? 'muted' : TONE[test.status] ?? 'secondary'} />;
        const age = (test: QaTest) => test.lastRun ? ageWords(t, test.lastRun.at, now, locale) : null;
        return {
            glyph: test => <StatusMark status={test.status} />,
            title: test => nameOf(t, test),
            titleSuffix: test => test.purpose === 'suite' ? <Badge>{t('plugins.qa.kind.suite', 'Suite')}</Badge> : null,
            titleSuffixOnTitleLine: () => true,
            // On a phone the state leads the second line; a wide list says it in its own column.
            bylineLead: (test, layout) => layout?.fieldColumns ? null : toned(test),
            byline: (test, layout) => [layout?.fieldColumns || byProject ? null : whereLabel(t, test), test.status === undefined ? null : note(test)]
                .filter(Boolean).join(' · ') || null,
            ...(byProject ? {} : { where: (test: QaTest) => <Text variant="meta" tone="secondary" numberOfLines={1} value={whereLabel(t, test)} /> }),
            fields: [
                { key: 'runBy', title: t('plugins.qa.column.runBy', 'Run by'), minWidth: 160, priority: 1,
                    render: test => test.runBy.length === 0 ? null
                        : <Text variant="meta" tone="secondary" numberOfLines={1} value={test.runBy.join(', ')} /> },
                { key: 'result', title: t('plugins.qa.column.result', 'Last result'), minWidth: 192, priority: 4, render: toned },
            ],
            age,
            accessibilityLabel: test => [
                nameOf(t, test), test.purpose === 'suite' ? t('plugins.qa.kind.suite', 'Suite') : null, whereLabel(t, test), word(test), test.status === undefined ? null : note(test),
            ].filter(Boolean).join(', '),
            testID: test => `qa.test.${test.key}`,
            columnTitles: {
                title: t('plugins.qa.column.test', 'Test'), where: t('plugins.qa.filter.project', 'Project'), age: t('plugins.qa.column.lastRun', 'Last run'),
            },
        };
    }, [byProject, locale, now, t]);

    const groupingOptions = [
        { value: 'project', label: t('plugins.qa.group.byProject', 'By project') },
        { value: 'needsYou', label: t('plugins.qa.group.needsYouFirst', 'Needs you first') },
    ];
    const chooseGrouping = (value: string) => setGrouping(value === 'needsYou' ? 'needsYou' : 'project');
    const rowActions = useMemo(() => ({ t, onOpenRun }), [onOpenRun, t]);
    const withTests = new Set(tests.flatMap(test => test.project ? [test.project.key] : [])).size;
    const narrowed = query.trim() !== '' || conditions.model.rows.length > 0;
    const composer = empty || adding
        ? <TrySomething onTry={props.onTry} {...(empty ? {} : { onCancel: () => setAdding(false) })} /> : null;

    return (
        <RowActionsContext.Provider value={rowActions}>
            <Collection
                testID="qa.overview"
                model={model}
                anatomy={anatomy}
                accessibilityLabel={t('plugins.qa.tests', 'Tests')}
                title={t('plugins.qa.tests', 'Tests')}
                titleKind="section"
                presentation="table"
                detail="none"
                scroll="page"
                pageColumn={empty ? 'reading' : 'dashboard'}
                minListWidth={420}
                minDetailWidth={320}
                preferredListRatio={1}
                loading={loading}
                useRowActions={useQaRowActions}
                search={{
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
                            {...(composer || loading || phone ? {} : { actions: <Button icon={<Icon name="add" size="small" />} title={t('plugins.qa.action.new', 'New test')}
                                onPress={() => setAdding(true)} testID="qa.new" /> })}
                        />
                        {props.openFailed ? <ContentInset><SurfaceState kind="error" size="line" accessibilitySemantics="alert"
                            title={t('plugins.qa.failed.open', 'That page didn’t open. Try it again.')} testID="qa.openFailed" /></ContentInset> : null}
                        <ReadNotices overview={overview} onRetry={props.onRetry} />
                        {composer}
                        {!flat && grouping === 'needsYou' ? null : <NeedsYou tests={tests.filter(test => test.needsYou)} phone={phone} onOpenRun={onOpenRun} />}
                        {empty ? null : <ContentInset>
                            <CollectionToolbar slots={slots} sectionSwitch={<Row gap="small" align="center" style={{ flexGrow: 1 }}>
                                {slots.title}{loading ? null : <Text variant="heading" tone="secondary" value={String(shown)} />}
                            </Row>}
                            {...(phone && !adding && !loading ? { primary: { label: t('plugins.qa.action.new', 'New test'), onPress: () => setAdding(true), testID: 'qa.new' } } : {})}
                            {...(flat ? {} : { views: { label: t('plugins.qa.group.label', 'Group'), value: grouping, options: groupingOptions, onChange: chooseGrouping } })}
                            refine={{ label: conditions.labels.title, activeCount: conditions.model.rows.length, conditions }} />
                        </ContentInset>}
                    </Stack>
                )}
                empty={empty ? null : (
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
