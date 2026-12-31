import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ProjectsListOutputV1Schema, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';

type ActionOptions = NonNullable<Parameters<UiHost['executeAction']>[2]>;
type DefinitionList = PluginActionResultById['workflow.definition.list'];
type SavedDefinition = DefinitionList['definitions'][number];
type RepoDefinition = NonNullable<DefinitionList['repoWorkflows']>[number];
type RunSummaries = PluginActionResultById['workflow.run.summaries'];
type SourceSummary = Extract<RunSummaries, { summaries: unknown }>['summaries'][number];
type AddressedSummary = Extract<RunSummaries, { runSummaries: unknown }>['runSummaries'][number];
type RunList = PluginActionResultById['workflow.run.list'];
type VerdictSource = Readonly<{ key: string; keyOf: (workflowRef: string, summary: AddressedSummary) => string | undefined }>;
type VerdictRun = VerdictSource & Readonly<{ runId: string }>;
type HistorySelection = Pick<PluginActionInputById['workflow.run.list'], 'projection' | 'states' | 'limit' | 'cursor'>;
type HistoryPage = Pick<RunList, 'nextCursor'> & Readonly<{
    runs: readonly (VerdictRun & Pick<RunList['runs'][number], 'visibleTeamId'>)[];
}>;
type HistoryRead = Readonly<{
    catalog: string;
    headRunId: string;
    goingRunIds: ReadonlySet<string>;
    /** The settled Runs this history was read from. */
    settledRunIds: ReadonlySet<string>;
    seen: ReadonlyMap<string, QaVerdict | null>;
    unresolvedSuiteTests: ReadonlyMap<string, readonly string[]>;
    settledCards: ReadonlyMap<string, AddressedSummary>;
}>;
type CardRun = Readonly<{ runId: string; settled: boolean }>;

type RepositoryVerdicts = QaVerdicts & Readonly<{ latestByKey: ReadonlyMap<string, QaVerdict> }>;

export type QaHostApi = Pick<UiHost, 'executeAction'>;

/** One Project and the checkout its files are read from. */
export type QaProject = Readonly<{
    key: string;
    label: string;
    /** The Account's own row for this checkout: the Workflow page finds the folder by it. */
    workspaceId: string;
    /** Other listed checkouts of this Project can also have run a saved suite. */
    checkoutIds?: readonly string[];
    /** None of the computers that have it can be reached. */
    offline: boolean;
    /** Missing when the Project has no computer to read its files from. */
    target?: NonNullable<ActionOptions['externalActionTarget']>;
}>;

export type QaPurpose = 'test' | 'suite';
export type QaOutcome = NonNullable<AddressedSummary['outcome']>;
/** `failedStepInvocationId` is the step to open the Run at. `origin` and `ownerAccountId` are there for a Run an Automation started; its page is addressed by them. */
export type QaVerdictRun = Readonly<{ runId: string }> & Pick<AddressedSummary, 'failedStepInvocationId' | 'origin' | 'ownerAccountId'>;
export type QaSuiteResult = QaVerdictRun & Readonly<{ suiteId: string; outcome: QaOutcome; at: string; failedStepTitle?: string }>;
export type QaVerdictProblem = Readonly<{ run: QaVerdictRun; outcome: QaOutcome }>
    & Pick<AddressedSummary, 'errorCode' | 'failedStepTitle' | 'missingControl'>;
/** What a finished Run, its own or a suite's, says about one test. */
export type QaVerdict = QaVerdictProblem & Readonly<{
    at: string;
    workspaceRefId?: AddressedSummary['workspaceRefId'];
    /** The tests of this suite that didn't pass in that Run. */
    redTests: readonly string[];
    hasUnlistedRedTests?: true;
    /** Actionable stops from the rows of this test in the same Run. */
    controlFailures?: readonly QaVerdictProblem[];
}>;
/** The newest verdict of each test, by its key in the list. A test that is still running keeps the one before. */
export type QaVerdicts = Readonly<{
    byKey: ReadonlyMap<string, QaVerdict>;
    /** False while a test may have a result that wasn't read. */
    complete: boolean;
    history?: HistoryRead;
}>;
export type QaSavedDefinition = SavedDefinition & Readonly<{
    purpose: QaPurpose;
    /** Missing until the summary is available; null means there has been no Run. */
    lastRun?: (NonNullable<SourceSummary['lastRun']> & QaVerdictRun) | null;
    /** What that Run says about the test. Absent while it goes on, and for a Run without a verdict. */
    outcome?: QaOutcome;
    /** The step that Run stopped at, by the name its author gave it. */
    failedStepTitle?: string;
    /** What the last Run of each suite says about it. */
    inSuites: readonly QaSuiteResult[];
}>;
export type QaRepositoryTest = Extract<RepoDefinition, { status: 'available' }> & Readonly<{ purpose: QaPurpose }>;
type QaRepositoryIssue = Exclude<RepoDefinition, { status: 'available' }>;

export type QaLibrary = Readonly<{
    definitions: readonly QaSavedDefinition[];
    needsYou: readonly Readonly<{ definitionId: string; runId: string; count: number }>[];
    verdicts: QaVerdicts;
    runSummariesError?: unknown;
}>;

export type QaProjectTests = Readonly<{
    definitions: readonly QaRepositoryTest[];
    issues: readonly QaRepositoryIssue[];
    truncated: boolean;
    /** The Project and branch the files stand on. Missing for a detached checkout and an older computer. */
    source?: DefinitionList['repoSource'];
}>;

export type QaRead<T> = Readonly<{ value: T; error?: undefined }> | Readonly<{ error: unknown; value?: undefined }>;

/** Each part arrives on its own, so one slow computer never holds back the rest. A missing part is still being read. */
export type QaOverview = Readonly<{
    projects?: QaRead<readonly QaProject[]>;
    library?: QaRead<QaLibrary>;
    tests: ReadonlyMap<string, QaRead<QaProjectTests>>;
    /** Each Project's results arrive as soon as its checkout answers. */
    repositoryVerdicts?: ReadonlyMap<string, RepositoryVerdicts>;
}>;

export const EMPTY_QA_OVERVIEW: QaOverview = Object.freeze({ tests: new Map() });

/** Worst first. */
const OUTCOMES: readonly QaOutcome[] = ['failed', 'not_set_up', 'flaky', 'not_run', 'skipped', 'passed'];

const FIRST_HISTORY_PAGE_SIZE = 8;

export const savedTestKey = (definitionId: string) => `saved:${definitionId}`;
export const repositoryTestKey = (projectKey: string, workflow: string) => `project:${projectKey}:${workflow}`;

export const checkoutTestKey = (workspaceId: string, workflow: string) => `checkout:${workspaceId}:${workflow}`;

export const isRed = (outcome: string | undefined) => outcome === 'failed' || outcome === 'not_set_up';
/** A Run that was stopped or skipped the test says nothing about it. */
const isVerdict = (outcome: QaOutcome | undefined): outcome is QaOutcome => outcome !== undefined && outcome !== 'not_run' && outcome !== 'skipped';

function readRunAddress(runId: string, result: AddressedSummary | undefined, failedStepInvocationId: string | undefined): QaVerdictRun {
    const { origin, ownerAccountId } = result ?? {};
    return { runId, ...(origin && ownerAccountId ? { origin, ownerAccountId } : {}), ...(failedStepInvocationId ? { failedStepInvocationId } : {}) };
}

/** A member can run once per table row. Its worst result is the verdict for this Run. */
function visitRunVerdicts({ key, runId, keyOf }: VerdictRun, result: AddressedSummary | undefined,
    visit: (key: string, verdict: QaVerdict) => void): void {
    if (!result) return;
    const { outcome, at, errorCode, failedStepTitle, failedStepInvocationId, missingControl, memberResults } = result;
    const members = new Map<string, QaVerdict>();
    const controlFailures = new Map<string, QaVerdictProblem[]>();
    let hasUnlistedRedTests = false;
    for (const member of memberResults ?? []) {
        if (!isVerdict(member.outcome)) continue;
        const test = keyOf(member.workflowRef, result);
        if (test === undefined) {
            hasUnlistedRedTests ||= isRed(member.outcome);
            continue;
        }
        const problem = { run: readRunAddress(runId, result, member.failedStepInvocationId), outcome: member.outcome,
            errorCode: member.errorCode, failedStepTitle: member.failedStepTitle, missingControl: member.missingControl };
        if (member.missingControl && isRed(member.outcome)) {
            const failures = controlFailures.get(test);
            if (failures) failures.push(problem);
            else controlFailures.set(test, [problem]);
        }
        const known = members.get(test);
        if (known && OUTCOMES.indexOf(known.outcome) <= OUTCOMES.indexOf(member.outcome)) continue;
        members.set(test, { ...problem, at: member.at, workspaceRefId: result.workspaceRefId, redTests: [] });
    }
    for (const [test, verdict] of members) {
        const failures = controlFailures.get(test);
        visit(test, failures ? { ...verdict, controlFailures: failures } : verdict);
    }
    if (isVerdict(outcome) && at) visit(key, { run: readRunAddress(runId, result, failedStepInvocationId), at, outcome, errorCode, failedStepTitle, missingControl,
        redTests: [...members].flatMap(([test, verdict]) => isRed(verdict.outcome) ? [test] : []),
        ...(hasUnlistedRedTests ? { hasUnlistedRedTests: true } : {}) });
}

/** Last-result cards and older Homes use the existing single Run summary for each file. */
function latestRepositoryResults(runs: readonly VerdictRun[], results: ReadonlyMap<string, AddressedSummary>): ReadonlyMap<string, QaVerdict> {
    const byKey = new Map<string, QaVerdict>();
    for (const run of runs) visitRunVerdicts(run, results.get(run.runId), (key, verdict) => {
        const known = byKey.get(key);
        if (!known || Date.parse(known.at) < Date.parse(verdict.at)) byKey.set(key, verdict);
    });
    return byKey;
}

const GOING_RUN_SELECTION = {
    projection: 'membership',
    states: ['queued', 'claimed', 'running', 'pause_requested', 'paused', 'interrupted', 'waiting_for_review'],
} satisfies HistorySelection;

function settledRunSelection(cursor: string | undefined): HistorySelection {
    return {
        projection: 'membership',
        states: ['succeeded', 'failed'],
        // Home's ordinary page size also fits an addressed results read.
        ...(cursor === undefined ? { limit: FIRST_HISTORY_PAGE_SIZE } : { cursor }),
    };
}

function historyUnsupported(error: unknown): boolean {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    return cause?.httpStatus === 400 && cause.errorCode === 'invalid-params';
}

/** Walk ordered Run pages for the catalog and reuse the older suffix when the prefix accounts for newly settled Runs. */
async function readVerdicts(input: Readonly<{
    hostApi: QaHostApi;
    signal: AbortSignal;
    catalog: string;
    sourceKeys: ReadonlySet<string>;
    cards: readonly CardRun[];
    previous?: QaVerdicts;
    list: (selection: HistorySelection) => Promise<HistoryPage>;
    publish: (verdicts: QaVerdicts, cards: ReadonlyMap<string, AddressedSummary>, error?: unknown) => void;
}>): Promise<void> {
    const { hostApi, signal, cards, list, publish, sourceKeys, catalog } = input;
    const sourceCount = sourceKeys.size;
    // Read going Runs before settled Runs. If one settles during this walk,
    // either this walk reads its verdict or the next refresh still knows its id.
    signal.throwIfAborted();
    const going = sourceCount > 0 ? await readSource(() => list(GOING_RUN_SELECTION)) : undefined;
    const goingRuns = going?.value?.runs ?? [];
    const goingRunIds = new Set(goingRuns.map(run => run.runId));
    let retain = going?.value !== undefined && going.value.nextCursor === undefined
        && goingRuns.every(run => run.visibleTeamId === null);
    let reusable = retain && input.previous?.complete && input.previous.history?.catalog === catalog
        ? input.previous.history : undefined;
    const missingFromPrefix = new Set(reusable?.goingRunIds);
    for (const runId of goingRunIds) missingFromPrefix.delete(runId);
    const settledRunIds = new Set<string>();
    const seen = new Map<string, QaVerdict | null>();
    const unresolvedSuiteTests = new Map<string, readonly string[]>();
    const cardResults = new Map<string, AddressedSummary>();
    let cursor: RunList['nextCursor'];
    let headRunId: string | undefined;
    let first = true;
    let sourcesSeen = 0;
    const record = (key: string, verdict: QaVerdict, canClearWith: readonly string[], laterVerdicts: ReadonlyMap<string, QaVerdict | null>) => {
        if (seen.has(key)) return;
        if (sourceKeys.has(key)) sourcesSeen += 1;
        const remaining = canClearWith.filter(test => {
            const later = laterVerdicts.get(test);
            return !later || isRed(later.outcome);
        });
        if (canClearWith.length > 0 && remaining.length === 0) seen.set(key, null);
        else {
            seen.set(key, verdict);
            if (remaining.length > 0) unresolvedSuiteTests.set(key, remaining);
        }
    };
    do {
        signal.throwIfAborted();
        let page: QaRead<HistoryPage> = { value: { runs: [] } };
        if (sourceCount > 0) {
            page = going?.error !== undefined && historyUnsupported(going.error)
                ? { error: going.error }
                : await readSource(() => list(settledRunSelection(cursor)));
        }
        const listed = page.value?.runs ?? [];
        if (listed.some(run => run.visibleTeamId !== null)) {
            retain = false;
            reusable = undefined;
        }
        if (first) {
            headRunId = listed[0]?.runId;
            for (const card of cards) {
                const result = card.settled ? reusable?.settledCards.get(card.runId) : undefined;
                if (result) cardResults.set(card.runId, result);
            }
        }
        const previousHeadId = reusable?.headRunId;
        const previousHead = previousHeadId === undefined ? -1 : listed.findIndex(run => run.runId === previousHeadId);
        const newerRuns = previousHead < 0 ? listed : listed.slice(0, previousHead);
        for (const { runId } of newerRuns) missingFromPrefix.delete(runId);
        // Home lists a repository Run once its hand-over has settled, so one can appear behind the previous head.
        const suffix = previousHead >= 0 && missingFromPrefix.size === 0
            && listed.slice(previousHead).every(run => reusable?.settledRunIds.has(run.runId)) ? reusable : undefined;
        if (previousHead >= 0 && !suffix) reusable = undefined;
        const runs = suffix ? newerRuns : listed;
        for (const { runId } of runs) goingRunIds.delete(runId);
        for (const { runId } of listed) settledRunIds.add(runId);
        const { read, error } = await readResults(hostApi, [
            ...(first ? cards.flatMap(({ runId }) => cardResults.has(runId) ? [] : [runId]) : []),
            ...runs.flatMap(({ runId }) => cardResults.has(runId) ? [] : [runId]),
        ], signal);
        if (first) for (const { runId } of cards) {
            const result = read.get(runId);
            if (result) cardResults.set(runId, result);
        }
        first = false;
        for (const run of runs) visitRunVerdicts(run, read.get(run.runId) ?? cardResults.get(run.runId), (key, verdict) => {
            record(key, verdict, isRed(verdict.outcome) && !verdict.hasUnlistedRedTests ? verdict.redTests : [], seen);
        });
        if (suffix) {
            for (const runId of suffix.settledRunIds) settledRunIds.add(runId);
            // Previous member passes were already accounted for when that suite
            // was visited. Only the new prefix can clear its remaining failures.
            const prefix = new Map(seen);
            for (const [key, verdict] of suffix.seen) {
                if (seen.has(key)) continue;
                if (verdict) record(key, verdict, suffix.unresolvedSuiteTests.get(key) ?? [], prefix);
                else seen.set(key, null);
            }
        }
        cursor = page.value?.nextCursor;
        const failure = page.error ?? error;
        const done = suffix !== undefined || cursor === undefined || sourcesSeen === sourceCount;
        const complete = done && failure === undefined;
        const byKey = new Map<string, QaVerdict>();
        for (const [key, verdict] of seen) if (verdict) byKey.set(key, verdict);
        const history = complete && retain && headRunId !== undefined ? {
            catalog, headRunId, goingRunIds, settledRunIds, seen, unresolvedSuiteTests,
            settledCards: new Map(cards.flatMap(({ runId, settled }) => {
                const result = cardResults.get(runId);
                return settled && result ? [[runId, result] as const] : [];
            })),
        } : undefined;
        // Keep the accepted prior suffix visible until the refresh reaches its head.
        if (reusable && !done && failure === undefined) continue;
        publish({ byKey, complete, ...(history ? { history } : {}) }, cardResults, failure);
        if (done || failure !== undefined) return;
    } while (cursor);
}

// Both list surfaces use the definition's authored purpose. A Workflow with no
// projected purpose cannot be classified by the catalog.
function readPurpose(row: object): QaPurpose | undefined {
    if ('purpose' in row && (row.purpose === 'test' || row.purpose === 'suite')) return row.purpose;
    return undefined;
}

async function readSource<T>(read: () => Promise<T>): Promise<QaRead<T>> {
    try {
        return { value: await read() };
    } catch (error) {
        return { error };
    }
}

/** A Project without its own name is listed by its folder. */
function projectLabel(label: string | null | undefined, rootPath: string): string {
    const name = label ?? rootPath;
    if (!/^(?:[/\\~]|[A-Za-z]:[/\\])/u.test(name)) return name;
    return name.split(/[/\\]+/u).filter(Boolean).at(-1) ?? name;
}

async function readProjects(hostApi: QaHostApi, serverId: string, signal: AbortSignal): Promise<readonly QaProject[]> {
    const page = ProjectsListOutputV1Schema.parse(await hostApi.executeAction('projects.list', { serverId }, { signal }));
    type Row = (typeof page.items)[number];
    // The same files stand in every checkout of a Project, so one is read: one that answers, then one linked to a Source.
    const rank = (row: Row) => (row.machineId ? 4 : 0) + (row.reachable === false ? 0 : 2) + (row.sourceId ? 1 : 0);
    const chosen = new Map<string, Row>();
    const checkoutIds = new Map<string, Set<string>>();
    for (const row of page.items) {
        if (!row.listed || row.hidden) continue;
        const ids = checkoutIds.get(row.project.projectKey);
        if (ids) ids.add(row.workspaceAddress.workspaceId);
        else checkoutIds.set(row.project.projectKey, new Set([row.workspaceAddress.workspaceId]));
        const current = chosen.get(row.project.projectKey);
        if (!current || rank(row) > rank(current)) chosen.set(row.project.projectKey, row);
    }
    return [...chosen.values()].map(({ project, label, rootPath, machineId, reachable, workspaceAddress }): QaProject => ({
        key: project.projectKey,
        label: projectLabel(label, rootPath),
        workspaceId: workspaceAddress.workspaceId,
        ...((checkoutIds.get(project.projectKey)?.size ?? 0) > 1 ? { checkoutIds: [...checkoutIds.get(project.projectKey)!] } : {}),
        offline: reachable === false,
        ...(machineId ? { target: { kind: 'machine', machineId,
            project: { machineId, directory: rootPath, workspaceRefId: workspaceAddress.workspaceId } } } : {}),
    }));
}

async function readLibrary(hostApi: QaHostApi, serverId: string | undefined, signal: AbortSignal,
    previous: QaVerdicts | undefined, publish: (library: QaLibrary) => void): Promise<void> {
    const definitions: QaSavedDefinition[] = [];
    let cursor: DefinitionList['nextCursor'];
    do {
        signal.throwIfAborted();
        const page = await hostApi.executeAction('workflow.definition.list', cursor ? { cursor } : {}, { signal });
        for (const definition of page.definitions) {
            const purpose = readPurpose(definition);
            if (purpose) definitions.push({ ...definition, purpose, inSuites: [] });
        }
        cursor = page.nextCursor;
    } while (cursor);

    const summaries = new Map<string, SourceSummary>();
    let pending = definitions.map(definition => definition.definitionId);
    const summaryRead = await readSource(async () => {
        while (pending.length > 0) {
            signal.throwIfAborted();
            const page = await hostApi.executeAction('workflow.run.summaries', {
                sourceArtifactIds: pending, recent: 1,
            }, { signal });
            if (!('summaries' in page)) throw new Error('Missing Workflow source summaries');
            for (const summary of page.summaries) summaries.set(summary.sourceArtifactId, summary);
            pending = page.remainingSourceArtifactIds;
        }
    });

    const sourceArtifactIds = definitions.map(({ definitionId }) => definitionId);
    const savedIds = new Set(sourceArtifactIds);
    const keyOf = (ref: string, { workspaceRefId }: AddressedSummary) => savedIds.has(ref) ? savedTestKey(ref)
        : workspaceRefId !== undefined && ref.startsWith('repo:') ? checkoutTestKey(workspaceRefId, ref) : undefined;
    let cardFacts: Pick<QaLibrary, 'definitions' | 'needsYou'> | undefined;
    await readVerdicts({
        hostApi, signal, previous, sourceKeys: new Set(sourceArtifactIds.map(savedTestKey)),
        catalog: JSON.stringify([serverId, definitions.map(({ definitionId, purpose }) => [definitionId, purpose]).sort()]),
        cards: [...summaries.values()].flatMap(({ lastRun }) => lastRun
            ? [{ runId: lastRun.runId, settled: lastRun.workflowCustodyState === 'settled' }] : []),
        list: async selection => {
            const page = await hostApi.executeAction('workflow.run.list', {
                ...selection, sourceArtifactIds,
            }, { signal });
            return { nextCursor: page.nextCursor, runs: page.runs.flatMap(({ id, sourceArtifactId, visibleTeamId }) =>
                sourceArtifactId ? [{ key: savedTestKey(sourceArtifactId), keyOf, runId: id, visibleTeamId }] : []) };
        },
        publish: (verdicts, results, historyError) => {
            cardFacts ??= projectLibraryCards(definitions, summaries, results);
            const runSummariesError = summaryRead.error ?? historyError;
            publish({ ...cardFacts, verdicts: { ...verdicts, complete: verdicts.complete && summaryRead.error === undefined },
                ...(runSummariesError === undefined ? {} : { runSummariesError }) });
        },
    });
}

function projectLibraryCards(definitions: readonly QaSavedDefinition[], summaries: ReadonlyMap<string, SourceSummary>,
    results: ReadonlyMap<string, AddressedSummary>): Pick<QaLibrary, 'definitions' | 'needsYou'> {
    const inSuites = new Map<string, QaSuiteResult[]>();
    for (const { sourceArtifactId: suiteId, lastRun } of summaries.values()) {
        if (!lastRun) continue;
        const result = results.get(lastRun.runId);
        const byTest = new Map<string, QaSuiteResult>();
        for (const { workflowRef, outcome, at, failedStepTitle, failedStepInvocationId } of result?.memberResults ?? []) {
            // One test can run once per row of a table; the worst of them is its result.
            const known = byTest.get(workflowRef);
            if (!known || OUTCOMES.indexOf(outcome) < OUTCOMES.indexOf(known.outcome)) {
                byTest.set(workflowRef, { suiteId, ...readRunAddress(lastRun.runId, result, failedStepInvocationId), outcome, at, failedStepTitle });
            }
        }
        for (const [test, result] of byTest) inSuites.set(test, [...inSuites.get(test) ?? [], result]);
    }

    const needsYou: QaLibrary['needsYou'][number][] = [];
    const withRuns = definitions.map((found): QaSavedDefinition => {
        const definition = { ...found, inSuites: inSuites.get(found.definitionId) ?? [] };
        const summary = summaries.get(definition.definitionId);
        if (!summary) return definition;
        const result = summary.lastRun ? results.get(summary.lastRun.runId) : undefined;
        const { outcome, failedStepTitle } = result ?? {};
        const lastRun = summary.lastRun ? { ...summary.lastRun, ...readRunAddress(summary.lastRun.runId, result, result?.failedStepInvocationId) } : null;
        if (summary.needsYouRunId) {
            needsYou.push({ definitionId: definition.definitionId, runId: summary.needsYouRunId, count: summary.needsYouCount });
        }
        return { ...definition, lastRun, outcome, failedStepTitle };
    });
    return { definitions: withRuns, needsYou };
}

/** Open one group of addressed results, following the response's byte cursor. */
async function readResults(hostApi: QaHostApi, runs: readonly string[], signal: AbortSignal) {
    const read = new Map<string, AddressedSummary>();
    const runIds = [...new Set(runs)];
    const { error } = await readSource(async () => {
        let cursor: string | undefined;
        do {
            if (runIds.length === 0) return;
            signal.throwIfAborted();
            const page = await hostApi.executeAction('workflow.run.summaries', { runIds, ...(cursor ? { cursor } : {}) }, { signal });
            if (!('runSummaries' in page)) throw new Error('Missing Workflow Run results');
            for (const summary of page.runSummaries) read.set(summary.runId, summary);
            cursor = page.nextCursor;
        } while (cursor);
    });
    return { read, error };
}

async function readProjectTests(hostApi: QaHostApi, project: QaProject, signal: AbortSignal): Promise<QaProjectTests> {
    if (!project.target) throw new Error('This Project has no computer');
    const page = await hostApi.executeAction('workflow.definition.list', { repositoryOnly: true }, {
        signal, externalActionTarget: project.target, machineAvailability: 'current',
    });
    const definitions: QaRepositoryTest[] = [];
    const issues: QaRepositoryIssue[] = [];
    for (const definition of page.repoWorkflows ?? []) {
        if (definition.status !== 'available') {
            issues.push(definition);
            continue;
        }
        const purpose = readPurpose(definition);
        if (purpose) definitions.push({ ...definition, purpose });
    }
    return { definitions, issues, truncated: page.repoWorkflowsTruncated === true, source: page.repoSource };
}

async function readRepositoryVerdicts(hostApi: QaHostApi, key: string, tests: QaProjectTests,
    serverId: string | undefined, signal: AbortSignal, previous: RepositoryVerdicts | undefined,
    publish: (verdicts: RepositoryVerdicts) => void): Promise<void> {
    const { definitions, source, truncated } = tests;
    if (definitions.length === 0) {
        publish({ byKey: new Map(), latestByKey: new Map(), complete: !truncated });
        return;
    }
    if (!source) {
        publish({ byKey: previous?.byKey ?? new Map(), latestByKey: previous?.latestByKey ?? new Map(), complete: false });
        return;
    }
    const called = new Set(definitions.map(definition => definition.workflow));
    const keyOf = (ref: string) => called.has(ref) ? repositoryTestKey(key, ref)
        : ref.includes(':') ? undefined : savedTestKey(ref);
    const files = definitions.map(({ workflow, purpose }) => ({
        key: repositoryTestKey(key, workflow),
        keyOf, purpose,
        asked: { projectIdentity: source.checkout.projectKey, branch: source.branch, normalizedRef: workflow },
    }));
    const repositoryWorkflows = files.map(({ asked }) => asked);
    const cardRead = await readSource(async () => {
        const page = await hostApi.executeAction('workflow.run.summaries', { repositoryWorkflows }, { signal });
        if (!('repositoryWorkflowSummaries' in page)) throw new Error('Missing repository Workflow results');
        return files.flatMap(({ key, keyOf }, index) => {
            const run = page.repositoryWorkflowSummaries[index]?.lastRun;
            // Repository summaries select settled Runs at Home.
            return run ? [{ key, keyOf, runId: run.runId, settled: true }] : [];
        });
    });
    const cards = cardRead.value ?? [];
    let latestByKey: ReadonlyMap<string, QaVerdict> | undefined;
    await readVerdicts({
        hostApi, signal, previous, sourceKeys: new Set(files.map(file => file.key)), cards,
        catalog: JSON.stringify([serverId, files.map(({ key, purpose, asked }) => JSON.stringify([key, purpose, asked])).sort()]),
        list: async selection => {
            const page = await hostApi.executeAction('workflow.run.list', {
                ...selection, repositoryWorkflows,
            }, { signal });
            return { nextCursor: page.nextCursor, runs: page.runs.flatMap(({ id, visibleTeamId }) => {
                const index = page.repositoryWorkflowIndexByRunId?.[id];
                const source = index === undefined ? undefined : files[index];
                return source ? [{ key: source.key, keyOf: source.keyOf, runId: id, visibleTeamId }] : [];
            }) };
        },
        publish: (verdicts, results, historyError) => {
            latestByKey ??= latestRepositoryResults(cards, results);
            publish({ ...verdicts, byKey: historyUnsupported(historyError) ? latestByKey : verdicts.byKey,
                latestByKey, complete: !truncated && verdicts.complete && cardRead.error === undefined });
        },
    });
}

/** Reads every part once and reports each as it settles. `previous` stays shown until its part has a new answer. */
export async function readQaOverview(input: Readonly<{
    hostApi: QaHostApi;
    /** The Home and Account this page is open for. */
    serverId?: string;
    active: boolean;
    signal: AbortSignal;
    previous?: QaOverview;
    onChange: (overview: QaOverview) => void;
}>): Promise<void> {
    const { hostApi, serverId, signal } = input;
    if (!input.active || signal.aborted) return;
    let overview = input.previous ?? EMPTY_QA_OVERVIEW;
    const settle = (next: Partial<QaOverview>) => {
        if (signal.aborted) return;
        overview = { ...overview, ...next };
        input.onChange(overview);
    };
    if (input.previous) {
        const library = overview.library?.value;
        settle({
            ...(library ? { library: { value: { ...library, verdicts: { ...library.verdicts, complete: false } } } } : {}),
            repositoryVerdicts: new Map([...overview.repositoryVerdicts ?? []].map(([key, result]) => [key, { ...result, complete: false }])),
        });
    }
    await Promise.all([
        readSource(() => readLibrary(hostApi, serverId, signal, input.previous?.library?.value?.verdicts, value => settle({ library: { value } }))).then(({ error }) => {
            if (error !== undefined) settle({ library: { error } });
        }),
        (async () => {
            const projects = serverId === undefined ? { value: [] }
                : await readSource(() => readProjects(hostApi, serverId, signal));
            const listed = projects.value ?? [];
            const keys = new Set(listed.map(project => project.key));
            settle({
                projects,
                tests: new Map([...overview.tests].filter(([key]) => keys.has(key))),
                repositoryVerdicts: new Map([...overview.repositoryVerdicts ?? []].filter(([key]) => keys.has(key))),
            });
            await Promise.all(listed.map(async project => {
                const tests = await readSource(() => readProjectTests(hostApi, project, signal));
                settle({ tests: new Map(overview.tests).set(project.key, tests) });
                if (signal.aborted || !tests.value) return;
                await readSource(() => readRepositoryVerdicts(hostApi, project.key, tests.value, serverId, signal,
                    input.previous?.repositoryVerdicts?.get(project.key),
                    value => settle({ repositoryVerdicts: new Map(overview.repositoryVerdicts).set(project.key, value) })));
            }));
        })(),
    ]);
}
