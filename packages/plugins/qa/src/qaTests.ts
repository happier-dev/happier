import {
    collectionConditionValueCountsFromFacts, compileEntityListFilterV1, createEntityFilterConditionCodecV1,
    createWorkflowInvocationRoute, createWorkflowRunRoute, defineEntityFilterFieldV1,
    matchEntityFilterKnownV1, matchEntityFilterSetV1, resolveWorkflowRunOccurrenceTarget, type EntityFilterRegistryV1, type SetSelectionV1,
} from '@happier-dev/plugin-ui';
import { hasCompleteProjectCatalog, includeQaResults, isFinishedQaRunState, isRed, qaCheckoutKey, qaCheckouts, qaRepositoryKey, savedTestKey,
    type QaOutcome, type QaOverview, type QaPurpose, type QaSavedDefinition, type QaVerdict, type QaVerdicts, type QaVerdictRun } from './overview.js';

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
    project: Readonly<{ key: string; label: string; branch?: string }> | null;
    checkoutIds?: readonly string[];
    unassignedResults?: readonly Readonly<{ suiteTitle: string; verdict: QaVerdict }>[];
    unassignedSuite?: string;
    /** The file it is kept in. */
    path?: string;
    duplicateTitleFile?: string;
    open: QaOpen;
    /** Absent while its result is unknown or a pass is still being confirmed. */
    status?: QaStatus;
    lastRun?: QaVerdictRun & Readonly<{ at: string }>;
    verdict?: QaVerdict;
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

function statusOf(run: LastRun, outcome: QaOutcome | undefined): QaStatus | undefined {
    if (run.invocationAttentionRequired || run.state === 'waiting_for_review') return 'waiting';
    if (isFinishedQaRunState(run.state)) {
        if (run.finishedAt === null) return;
        return outcome ?? (run.state === 'succeeded' ? 'passed' : 'failed');
    }
    switch (run.state) {
        case 'queued': case 'claimed': case 'running': case 'pause_requested': case 'paused': return 'running';
        default: return 'stopped';
    }
}

/** Saved source cards also carry live state and can answer when addressed history is unavailable. */
function savedCardResult({ lastRun, outcome, failedStepTitle }: QaSavedDefinition): Pick<QaTest, 'status' | 'lastRun' | 'failedStepTitle'> {
    if (!lastRun) return {};
    return { status: statusOf(lastRun, outcome), failedStepTitle,
        lastRun: { runId: lastRun.runId, at: lastRun.finishedAt ?? lastRun.startedAt,
            ...(lastRun.origin && lastRun.ownerAccountId ? { origin: lastRun.origin, ownerAccountId: lastRun.ownerAccountId } : {}),
            ...(lastRun.failedStepInvocationId ? { failedStepInvocationId: lastRun.failedStepInvocationId } : {}) } };
}

function fileTitle(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/u, '');
}

function compareQaTests(left: QaTest, right: QaTest): number {
    const rank = (test: QaTest) => test.needsYou ? -1 : test.status ? QA_STATUSES.indexOf(test.status) : QA_STATUSES.length;
    return rank(left) - rank(right) || left.title.localeCompare(right.title) || left.key.localeCompare(right.key);
}

type HistoryConfirmation = 'complete' | 'ordered';

function ownHistoryConfirmation(history: QaVerdicts | undefined, key: string): HistoryConfirmation | undefined {
    if (history?.complete) return 'complete';
    const verdict = history?.byKey.get(key);
    if (verdict && !verdict.outsideReadOrder) return 'ordered';
}

function canShowPass(test: QaTest, verdict: QaVerdict | undefined, own: HistoryConfirmation | undefined, otherPending: boolean, reading: boolean,
    previousPass: string | undefined): boolean {
    if (test.purpose !== 'test') return true;
    const runId = verdict?.run.runId ?? test.lastRun?.runId;
    if (runId !== undefined && runId === previousPass) return true;
    // Once the read ends, complete own history is enough even if another group could only supply a fallback.
    return own !== undefined && !otherPending && (!verdict?.outsideReadOrder || (!reading && own === 'complete'));
}

/** Every test and suite that has been read, those that need the person first. */
export function listQaTests(overview: QaOverview): readonly QaTest[] {
    const library = overview.library?.value;
    const savedDefinitions = library?.definitions ?? [];
    const needsYou = new Map(library?.needsYou.map(entry => [entry.definitionId, entry]));
    const titles = new Map(savedDefinitions.map(({ definitionId, metadata }) => [definitionId, metadata?.title]));
    const repository = new Map<string, QaTest>();
    const confirmedRepositoryTests = new Map<string, HistoryConfirmation>();
    const reading = overview.reading === true;
    const savedSuitesPending = reading && (!library
        || (!library.verdicts.complete && savedDefinitions.some(({ purpose }) => purpose === 'suite')));
    let repositorySuitesPending = reading && (!overview.projects || overview.projects.incomplete === true);
    for (const project of qaCheckouts(overview)) {
        const checkoutKey = qaCheckoutKey(project);
        const catalog = overview.tests.get(checkoutKey);
        const history = overview.repositoryVerdicts?.get(checkoutKey);
        const { definitions = [], source } = catalog?.value ?? {};
        repositorySuitesPending ||= reading && (!catalog || catalog.error !== undefined || catalog.value?.truncated === true
            || (definitions.some(({ purpose }) => purpose === 'suite')
                && history?.complete !== true));
        const titleCounts = new Map<string, number>();
        for (const { title } of definitions) {
            if (title !== undefined) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
        }
        for (const { workflow, purpose, title, path, consent } of definitions) {
            const key = qaRepositoryKey(checkoutKey, workflow, source, overview.serverId);
            if (purpose === 'test' && confirmedRepositoryTests.get(key) !== 'complete') {
                const confirmation = ownHistoryConfirmation(history, key);
                if (confirmation) confirmedRepositoryTests.set(key, confirmation);
            }
            const known = repository.get(key);
            if (known) {
                repository.set(key, { ...known, checkoutIds: [...known.checkoutIds ?? [], project.workspaceId] });
                continue;
            }
            repository.set(key, {
                key, purpose, title: title ?? fileTitle(path), path,
                ...(title !== undefined && (titleCounts.get(title) ?? 0) > 1
                    ? { duplicateTitleFile: path.slice(path.lastIndexOf('/') + 1) } : {}),
                project: { key: project.key, label: project.label, ...(source ? { branch: source.branch } : {}) }, runBy: [],
                checkoutIds: [project.workspaceId],
                open: { kind: 'repository', workflow, workspaceId: project.workspaceId },
                ...(consent === 'trusted' ? {} : { consent }),
            });
        }
    }
    const saved = savedDefinitions.map((definition): QaTest => {
        const { definitionId } = definition;
        const needs = needsYou.get(definitionId);
        return {
            key: savedTestKey(definitionId), purpose: definition.purpose, project: null,
            title: definition.metadata?.title ?? '',
            open: { kind: 'saved', definitionId },
            runBy: definition.suiteIds.map(suiteId => titles.get(suiteId) ?? '').filter(Boolean),
            ...(definition.suiteIds.length === 0 ? {} : { status: 'not_run' }),
            ...savedCardResult(definition),
            ...(needs ? { needsYou: { runId: needs.runId, count: needs.count } } : {}),
        };
    });
    const results = new Map<string, QaVerdict>();
    const merge = (verdicts: ReadonlyMap<string, QaVerdict> | undefined) => {
        for (const [key, latest] of verdicts ?? []) includeQaResults(results, key, latest);
    };
    merge(library?.verdicts.byKey);
    for (const project of overview.repositoryVerdicts?.values() ?? []) merge(project.byKey);

    const unassigned = new Map<string, Array<{ suiteTitle: string; verdict: QaVerdict }>>();
    for (const verdict of results.values()) {
        const origin = verdict.unassigned;
        if (!origin?.workspaceId) continue;
        const memberKey = JSON.stringify([origin.workspaceId, origin.workflow]);
        const records = unassigned.get(memberKey) ?? [];
        records.push({ suiteTitle: saved.find(suite => suite.key === origin.suiteKey)?.title ?? '', verdict });
        unassigned.set(memberKey, records);
    }
    const tests = [...(overview.projectScoped ? [] : saved), ...repository.values()];
    const byKey = new Map(tests.map(({ key, title }, index) => [key, { title, index }]));
    return tests.map((test): QaTest => {
        const { open } = test;
        const occurrences = open.kind === 'repository' ? (test.checkoutIds ?? []).flatMap(id =>
            unassigned.get(JSON.stringify([id, open.workflow])) ?? []) : [];
        const row = occurrences.length ? { ...test, unassignedResults: occurrences } : test;
        const verdict = results.get(test.key);
        const confirmPass = canShowPass(row, verdict,
            test.project ? confirmedRepositoryTests.get(test.key) : ownHistoryConfirmation(library?.verdicts, test.key),
            test.project ? savedSuitesPending : repositorySuitesPending, reading, overview.confirmedPasses?.get(test.key));
        if (!verdict) return !confirmPass && row.status === 'passed' ? { ...row, status: undefined } : row;
        const latest = verdict;
        const { redTests } = latest;
        const failed = redTests.flatMap(({ key, outcome }) => {
            const member = byKey.get(key);
            return member && (test.project || outcome === 'failed') ? [{ key, ...member }] : [];
        });
        if (!test.project) failed.sort((left, right) => left.index - right.index);
        const live = (test.status === 'waiting' || test.status === 'running') && test.lastRun
            && Date.parse(test.lastRun.at) >= Date.parse(latest.at);
        return {
            ...row, verdict,
            ...(live ? {} : { status: !confirmPass && latest.outcome === 'passed' ? undefined : latest.outcome,
                failedStepTitle: latest.failedStepTitle, lastRun: { ...latest.run, at: latest.at } }),
            ...(failed.length === 0 ? {} : { failedTests: failed.map(({ key, title }) => ({ key, title })) }),
        };
    }).sort(compareQaTests);
}

/** A refresh can keep showing the passes this mount has already confirmed. */
export function confirmedQaPasses(overview: QaOverview): ReadonlyMap<string, string> {
    return new Map(listQaTests(overview).flatMap(({ key, purpose, status, lastRun }) =>
        purpose === 'test' && status === 'passed' && lastRun ? [[key, lastRun.runId] as const] : []));
}

/** What didn't pass, each failure once: a suite counts only while none of the tests it failed through is red itself. */
export function listQaFailures(tests: readonly QaTest[]): readonly QaTest[] {
    const failed = tests.filter(test => test.status === 'failed');
    const keys = new Set(failed.map(test => test.key));
    return failed.filter(test => !test.failedTests?.some(({ key }) => keys.has(key)));
}

export type QaNeedsYouRow = Readonly<{
    key: string;
    project: QaTest['project'];
    /** Every test this one problem stopped. */
    tests: readonly QaTest[];
    /** The Runs to open, newest first and each at its first failed step; one per test unless a suite ran several. */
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
    const projectByCheckout = new Map<string, NonNullable<QaTest['project']>>();
    for (const { key, label, workspaceId } of qaCheckouts(overview)) projectByCheckout.set(workspaceId, { key, label });
    let suiteTitles: Map<string, { definitionId: string; title: string }> | undefined;
    const all = [...tests];
    for (const [key, verdict] of saved?.byKey ?? []) {
        const member = verdict.unassigned;
        if (!member || !isRed(verdict.outcome)) continue;
        const project = member.workspaceId ? projectByCheckout.get(member.workspaceId) : undefined;
        if (overview.projectScoped && !project) continue;
        suiteTitles ??= new Map(overview.library?.value?.definitions.map(({ definitionId, metadata }) =>
            [savedTestKey(definitionId), { definitionId, title: metadata?.title ?? '' }]));
        const suite = suiteTitles.get(member.suiteKey);
        if (!suite) continue;
        all.push({
            key, verdict, purpose: 'test',
            title: tests.find(test => test.open.kind === 'repository' && test.open.workflow === member.workflow
                && test.checkoutIds?.includes(member.workspaceId ?? ''))?.title ?? fileTitle(member.workflow),
            project: project ?? null,
            open: { kind: 'saved', definitionId: suite.definitionId }, runBy: [suite.title], unassignedSuite: suite.title,
        });
    }
    const byKey = new Map(all.map(test => [test.key, test.verdict]));
    const rows = new Map<string, Omit<QaNeedsYouRow, 'tests' | 'runs'> & {
        tests: QaTest[];
        runs: Map<string, { run: QaVerdictRun; at: number; memberAt?: string }>;
    }>();
    for (const test of all) {
        const { verdict } = test;
        if (!verdict || !isRed(verdict.outcome)) continue;
        const members = verdict.redTests.map(({ key }) => byKey.get(key));
        if (members.some(member => member && isRed(member.outcome))) continue;
        if (!verdict.hasUnlistedRedTests && members.length > 0
            && members.every(member => member && Date.parse(member.at) > Date.parse(verdict.at))) continue;
        const workspaceId = verdict.run.workspaceRefId;
        const project = test.project ?? (workspaceId === undefined ? undefined : projectByCheckout.get(workspaceId)) ?? null;
        for (const { run, outcome, errorCode, failedStepTitle, missingControl, memberAt } of verdict.controlFailures ?? [verdict]) {
            const problem = missingControl ? JSON.stringify([project?.key ?? QA_SAVED_GROUP, project?.branch, missingControl], sortedKeys) : test.key;
            let row = rows.get(problem);
            if (!row) {
                row = { key: problem, project, tests: [], runs: new Map(), outcome, errorCode, failedStepTitle, missingControl };
                rows.set(problem, row);
            }
            if (row.tests.at(-1) !== test) row.tests.push(test);
            const known = row.runs.get(run.runId);
            // Within one Run, open the first member that hit the control.
            if (!known || (memberAt && known.memberAt && Date.parse(memberAt) < Date.parse(known.memberAt))) {
                row.runs.set(run.runId, { run, at: Date.parse(verdict.at), memberAt });
            }
        }
    }
    const complete = saved?.complete === true
        && hasCompleteProjectCatalog(overview)
        && qaCheckouts(overview).every(project => repository?.get(qaCheckoutKey(project))?.complete === true);
    return {
        rows: [...rows.values()].map(row => ({
            ...row, runs: [...row.runs.values()].sort((left, right) => right.at - left.at).map(({ run }) => run),
        })),
        complete,
    };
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

/** The editor of what an app can do, in that Project, starting with this page. */
export function qaEditFeatureHref(workspaceId: string, feature: string, serverId: string): string {
    return `/projects/app-map?workspaceRefId=${encodeURIComponent(workspaceId)}&serverId=${encodeURIComponent(serverId)}&feature=${encodeURIComponent(feature)}`;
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
        const text = [test.title, test.path, test.project?.label, test.project?.branch].filter(Boolean).join('\n').toLocaleLowerCase();
        return words.every(word => text.includes(word));
    };
}
