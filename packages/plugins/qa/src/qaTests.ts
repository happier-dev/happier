import {
    collectionConditionValueCountsFromFacts, compileEntityListFilterV1, createEntityFilterConditionCodecV1,
    createWorkflowInvocationRoute, createWorkflowRunRoute, defineEntityFilterFieldV1,
    matchEntityFilterKnownV1, matchEntityFilterSetV1, resolveWorkflowRunOccurrenceTarget, type EntityFilterRegistryV1, type SetSelectionV1,
} from '@happier-dev/plugin-ui';
import { repositoryTestKey, savedTestKey, type QaOutcome, type QaOverview, type QaPurpose, type QaSavedDefinition, type QaVerdict, type QaVerdictRun } from './overview.js';

type LastRun = NonNullable<QaSavedDefinition['lastRun']>;

/** What stands behind a test now, the ones that ask for the person first. */
export const QA_STATUSES = ['waiting', 'failed', 'not_set_up', 'running', 'stopped', 'flaky', 'passed', 'skipped', 'not_run'] as const;
export type QaStatus = (typeof QA_STATUSES)[number];

export type QaOpen =
    | Readonly<{ kind: 'saved'; definitionId: string }>
    | Readonly<{ kind: 'repository'; workflow: string; workspaceId: string }>;

export type QaTest = Readonly<{
    key: string;
    purpose: QaPurpose;
    title: string;
    /** Null: saved in the person's Workflows, which belong to no Project. */
    project: Readonly<{ key: string; label: string }> | null;
    /** The file it is kept in. */
    path?: string;
    duplicateTitleFile?: string;
    open: QaOpen;
    /** Absent while nothing is known about its Runs. */
    status?: QaStatus;
    lastRun?: QaVerdictRun & Readonly<{ at: string }>;
    /** The step its last Run stopped at. Absent when that step has no name. */
    failedStepTitle?: string;
    /** Titles of the suites whose last Run had this test. */
    runBy: readonly string[];
    /** Its Runs that wait for the person. */
    needsYou?: Readonly<{ runId: string; count: number }>;
    /** The tests that didn't pass in this suite's last Run. */
    failedTests?: readonly Readonly<{ key: string; title: string }>[];
    /** A file the person has not allowed to run as it stands now. */
    consent?: 'changed_since_approved' | 'review_required';
}>;

/** The group key of tests saved in the person's Workflows. A Project key is never empty. */
export const QA_SAVED_GROUP = '';

function statusOf(run: LastRun, outcome: QaOutcome | undefined): QaStatus {
    if (run.invocationAttentionRequired || run.state === 'waiting_for_review') return 'waiting';
    if (outcome !== undefined) return outcome;
    switch (run.state) {
        case 'succeeded': return 'passed';
        case 'failed': return 'failed';
        case 'queued': case 'claimed': case 'running': case 'pause_requested': case 'paused': return 'running';
        default: return 'stopped';
    }
}

/** The newest thing known about a saved test: its own last Run, or the last Run of a suite that has it. */
function newestResult({ lastRun, outcome, failedStepTitle, inSuites }: QaSavedDefinition): Pick<QaTest, 'status' | 'lastRun' | 'failedStepTitle'> {
    const own = lastRun ? { status: statusOf(lastRun, outcome), failedStepTitle,
        lastRun: { runId: lastRun.runId, at: lastRun.finishedAt ?? lastRun.startedAt,
            ...(lastRun.origin && lastRun.ownerAccountId ? { origin: lastRun.origin, ownerAccountId: lastRun.ownerAccountId } : {}),
            ...(lastRun.failedStepInvocationId ? { failedStepInvocationId: lastRun.failedStepInvocationId } : {}) } } : undefined;
    // A suite that ended before it reached the test says nothing about it.
    const newest = inSuites.filter(result => result.outcome !== 'not_run')
        .reduce<Required<Pick<QaTest, 'status' | 'lastRun'>> & Pick<QaTest, 'failedStepTitle'> | undefined>((latest, { suiteId: _suiteId, outcome: status, at, failedStepTitle, ...run }) =>
            latest && Date.parse(latest.lastRun.at) >= Date.parse(at) ? latest : { status, failedStepTitle, lastRun: { ...run, at } }, own);
    return newest ?? (lastRun === undefined ? {} : { status: 'not_run' });
}

function fileTitle(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/u, '');
}

function compareQaTests(left: QaTest, right: QaTest): number {
    const rank = (test: QaTest) => test.needsYou ? -1 : test.status ? QA_STATUSES.indexOf(test.status) : QA_STATUSES.length;
    return rank(left) - rank(right) || left.title.localeCompare(right.title) || left.key.localeCompare(right.key);
}

/** Every test and suite that has been read, those that need the person first. */
export function listQaTests(overview: QaOverview): readonly QaTest[] {
    const library = overview.library?.value;
    const savedDefinitions = library?.definitions ?? [];
    const needsYou = new Map(library?.needsYou.map(entry => [entry.definitionId, entry]));
    const titles = new Map(savedDefinitions.map(({ definitionId, metadata }) => [definitionId, metadata?.title]));
    const failedTestsBySuiteId = new Map<string, Readonly<{ key: string; title: string }>[]>();
    for (const { definitionId: id, metadata, inSuites } of savedDefinitions) {
        let seenSuites: Set<string> | undefined;
        for (const result of inSuites) {
            if (result.outcome !== 'failed') continue;
            if (seenSuites?.has(result.suiteId)) continue;
            (seenSuites ??= new Set()).add(result.suiteId);
            const entry = { key: savedTestKey(id), title: metadata?.title ?? '' };
            const list = failedTestsBySuiteId.get(result.suiteId);
            if (list) list.push(entry);
            else failedTestsBySuiteId.set(result.suiteId, [entry]);
        }
    }
    const saved = savedDefinitions.map((definition): QaTest => {
        const { definitionId } = definition;
        const failedTests = failedTestsBySuiteId.get(definitionId) ?? [];
        const needs = needsYou.get(definitionId);
        const result = newestResult(definition);
        return {
            key: savedTestKey(definitionId), purpose: definition.purpose, project: null,
            title: definition.metadata?.title ?? '',
            open: { kind: 'saved', definitionId },
            runBy: definition.inSuites.map(({ suiteId }) => titles.get(suiteId) ?? '').filter(Boolean),
            ...result,
            ...(needs ? { needsYou: { runId: needs.runId, count: needs.count } } : {}),
            ...(failedTests.length === 0 ? {} : { failedTests }),
        };
    });
    const repository = (overview.projects?.value ?? []).flatMap(project => {
        const definitions = overview.tests.get(project.key)?.value?.definitions ?? [];
        const titleCounts = new Map<string, number>();
        const titleOf = new Map(definitions.map(({ workflow, title, path }) => [repositoryTestKey(project.key, workflow), title ?? fileTitle(path)]));
        for (const { title } of definitions) {
            if (title !== undefined) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
        }
        return definitions.map(({ workflow, purpose, title, path, consent }): QaTest => {
            const key = repositoryTestKey(project.key, workflow);
            const verdict = overview.repositoryVerdicts?.get(project.key)?.latestByKey.get(key);
            return {
                key, purpose,
                title: title ?? fileTitle(path), path,
                ...(title !== undefined && (titleCounts.get(title) ?? 0) > 1
                    ? { duplicateTitleFile: path.slice(path.lastIndexOf('/') + 1) } : {}),
                project: { key: project.key, label: project.label }, runBy: [],
                open: { kind: 'repository', workflow, workspaceId: project.workspaceId },
                ...(verdict ? { status: verdict.outcome, failedStepTitle: verdict.failedStepTitle, lastRun: { ...verdict.run, at: verdict.at } } : {}),
                ...(verdict?.redTests.length ? { failedTests: verdict.redTests.map(test => ({ key: test, title: titleOf.get(test) ?? '' })) } : {}),
                ...(consent === 'trusted' ? {} : { consent }),
            };
        });
    });
    return [...saved, ...repository].sort(compareQaTests);
}

/** What didn't pass, each failure once: a suite counts only while none of the tests it failed through is red itself. */
export function listQaFailures(tests: readonly QaTest[]): readonly QaTest[] {
    const failed = tests.filter(test => test.status === 'failed');
    const keys = new Set(failed.map(test => test.key));
    return failed.filter(test => !test.failedTests?.some(({ key }) => keys.has(key)));
}

export type QaNeedsYouRow = Readonly<{
    /** Every test this one problem stopped. */
    tests: readonly QaTest[];
    /** The Runs to open, each at its first failed step; one per test unless a suite ran several. */
    runs: readonly QaVerdictRun[];
}> & Pick<QaVerdict, 'outcome' | 'errorCode' | 'failedStepTitle' | 'missingControl'>;

const sortedKeys = (_key: string, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : 1)) : value;

/**
 * The tests whose newest result is red, until a newer Run passes; having looked at one doesn't take it away. Tests of one
 * Project that miss the same control are one row, and so are those that find it more than once. A suite counts only while
 * none of its own red tests does. `complete` is false while a red test may be missing here.
 */
export function listQaNeedsYou(
    overview: QaOverview,
    tests: readonly QaTest[] = listQaTests(overview),
): Readonly<{ rows: readonly QaNeedsYouRow[]; complete: boolean }> {
    const saved = overview.library?.value?.verdicts;
    const repository = overview.repositoryVerdicts;
    const isRed = (verdict: QaVerdict | undefined): verdict is QaVerdict => verdict?.outcome === 'failed' || verdict?.outcome === 'not_set_up';
    const rows = new Map<string, QaNeedsYouRow>();
    for (const test of tests) {
        const verdicts = test.project ? repository?.get(test.project.key) : saved;
        const verdict = verdicts?.byKey.get(test.key);
        if (!isRed(verdict) || verdict.redTests.some(key => isRed(verdicts?.byKey.get(key)))) continue;
        const { run, outcome, errorCode, failedStepTitle, missingControl } = verdict;
        const problem = missingControl ? JSON.stringify([test.project?.key ?? QA_SAVED_GROUP, missingControl], sortedKeys) : test.key;
        const row = rows.get(problem);
        rows.set(problem, row ? { ...row, tests: [...row.tests, test], runs: row.runs.some(({ runId }) => runId === run.runId) ? row.runs : [...row.runs, run] }
            : { tests: [test], runs: [run], outcome, errorCode, failedStepTitle, missingControl });
    }
    const complete = saved?.complete === true
        && overview.projects?.value?.every(project => repository?.get(project.key)?.complete === true) === true;
    return { rows: [...rows.values()], complete };
}

/** The page of the Workflow behind a test, on the Home this page is open for. */
export function qaTestHref(open: QaOpen, serverId: string | undefined): string {
    const home = serverId === undefined ? '' : `serverId=${encodeURIComponent(serverId)}`;
    if (open.kind === 'saved') return `/workflows/${encodeURIComponent(open.definitionId)}${home && `?${home}`}`;
    return `/workflows/new?${home && `${home}&`}projectSourceId=${encodeURIComponent(open.workspaceId)}&workflow=${encodeURIComponent(open.workflow)}`;
}

/** The page that writes a new suite, into that Project or into the person's own Workflows. */
export function qaNewSuiteHref(workspaceId: string | undefined, serverId: string | undefined): string {
    const home = serverId === undefined ? '' : `&serverId=${encodeURIComponent(serverId)}`;
    return `/workflows/new?purpose=suite${home}${workspaceId === undefined ? '' : `&projectSourceId=${encodeURIComponent(workspaceId)}`}`;
}

/** The page of a Run, at its first failed step. The person's own Automation keeps its Runs on a page of its own. */
export function qaRunHref({ runId, failedStepInvocationId, origin, ownerAccountId }: QaVerdictRun,
    viewer: Readonly<{ serverId: string; accountId?: string | null }> | undefined): string {
    const target = (origin && ownerAccountId ? resolveWorkflowRunOccurrenceTarget(runId, { origin, ownerAccountId }, viewer?.accountId) : null) ?? runId;
    return failedStepInvocationId ? createWorkflowInvocationRoute(target, failedStepInvocationId, viewer?.serverId)
        : createWorkflowRunRoute(target, viewer?.serverId);
}

type Selection = SetSelectionV1<string>;
export type QaFilter = Readonly<{ project?: Selection; status?: Selection; purpose?: Selection }>;
type QaFilterFieldId = keyof QaFilter;

const strings = (value: unknown): readonly string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

function setField(id: QaFilterFieldId, valueOf: (test: QaTest) => string | undefined, options: readonly string[] = []) {
    return defineEntityFilterFieldV1<QaFilter, QaTest, Selection>({
        id, kind: 'set', evaluators: ['list'],
        readSelection: filter => filter[id],
        replaceSelection: (filter, selection) => {
            const { [id]: _replaced, ...rest } = filter;
            return selection === undefined ? rest : { ...rest, [id]: selection };
        },
        match: (selection, test) => {
            const value = valueOf(test);
            return matchEntityFilterSetV1(selection, wanted => value === undefined ? 'unavailable' : matchEntityFilterKnownV1(value === wanted));
        },
        conditions: createEntityFilterConditionCodecV1<Selection>({
            encoding: 'set', valueOptions: () => options,
            parseValue: value => {
                const { include, exclude } = value as Readonly<{ include?: unknown; exclude?: unknown }>;
                return { include: strings(include), exclude: strings(exclude) };
            },
        }),
    });
}

export const QA_FILTER_REGISTRY: EntityFilterRegistryV1<QaFilter, QaTest> = Object.freeze([
    setField('project', test => test.project?.key ?? QA_SAVED_GROUP),
    setField('status', test => test.status, QA_STATUSES),
    setField('purpose', test => test.purpose, ['test', 'suite']),
]);

export function countQaFilterValues(
    tests: readonly QaTest[], request: Parameters<typeof collectionConditionValueCountsFromFacts>[2],
) {
    return collectionConditionValueCountsFromFacts(QA_FILTER_REGISTRY, {}, request, () => tests);
}

/** One predicate for the search and the filter in force. A test whose Runs are unknown matches no status. */
export function compileQaTestMatch(query: string, filter: QaFilter): (test: QaTest) => boolean {
    const matches = compileEntityListFilterV1(QA_FILTER_REGISTRY, filter);
    const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    return test => {
        if (matches(test) !== 'match') return false;
        if (words.length === 0) return true;
        const text = [test.title, test.path, test.project?.label].filter(Boolean).join('\n').toLocaleLowerCase();
        return words.every(word => text.includes(word));
    };
}
