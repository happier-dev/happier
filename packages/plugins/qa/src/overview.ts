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
type SuiteMember = NonNullable<AddressedSummary['memberResults']>[number];
type UnassignedMember = Readonly<{ suiteKey: string; workflow: string; workspaceId?: string }>;
type MemberAddress = string | UnassignedMember;
type VerdictSource = Readonly<{
    key: string;
    keyOf: (workflowRef: string, summary: AddressedSummary, member: SuiteMember, suiteKey: string) => MemberAddress | undefined;
}>;
type VerdictRun = VerdictSource & Readonly<{ runId: string }>;
type HistorySelection = Pick<PluginActionInputById['workflow.run.list'], 'projection' | 'states' | 'limit' | 'cursor'>;
type HistoryPage = Pick<RunList, 'nextCursor'> & Readonly<{
    runs: readonly (VerdictRun & Pick<RunList['runs'][number], 'visibleTeamId' | 'workflowCustodyState' | 'finishedAt'>)[];
}>;
type RunVerdicts = readonly (readonly [string, QaVerdict])[];
type HistoryRead = Readonly<{
    catalog: string;
    settledVerdicts: ReadonlyMap<string, RunVerdicts>;
    settledCards: ReadonlyMap<string, AddressedSummary>;
}>;
type CardRun = VerdictRun & Readonly<{ settled: boolean }>;

type RepositoryVerdicts = QaVerdicts & Readonly<{
    runSummariesError?: unknown;
}>;

export type QaHostApi = Pick<UiHost, 'executeAction'>;

/** One Project and the checkout its files are read from. */
export type QaProject = Readonly<{
    key: string;
    label: string;
    /** The Account's own row for this checkout: the Workflow page finds the folder by it. */
    workspaceId: string;
    /** Distinguishes additional listed checkouts within the same Project. */
    checkoutKey?: string;
    /** None of the computers that have it can be reached. */
    offline: boolean;
    /** Missing when the Project has no computer to read its files from. */
    target?: NonNullable<ActionOptions['externalActionTarget']>;
}>;

export type QaPurpose = 'test' | 'suite';
export type QaOutcome = NonNullable<AddressedSummary['outcome']>;
/** `failedStepInvocationId` is the step to open the Run at. `origin` and `ownerAccountId` are there for a Run an Automation started; its page is addressed by them. */
export type QaVerdictRun = Readonly<{ runId: string }>
    & Pick<AddressedSummary, 'failedStepInvocationId' | 'origin' | 'ownerAccountId' | 'workspaceRefId'>;
export type QaVerdictProblem = Readonly<{ run: QaVerdictRun; outcome: QaOutcome; memberAt?: string }>
    & Pick<AddressedSummary, 'errorCode' | 'failedStepTitle' | 'missingControl'>;
/** What a finished Run, its own or a suite's, says about one test. */
export type QaVerdict = QaVerdictProblem & Readonly<{
    at: string;
    /** The tests of this suite that didn't pass in that Run. */
    redTests: readonly Readonly<{ key: string; outcome: QaOutcome }>[];
    hasUnlistedRedTests?: true;
    unassigned?: UnassignedMember;
    /** Actionable stops from the rows of this test in the same Run. */
    controlFailures?: readonly QaVerdictProblem[];
}>;
/** The newest verdict of each test. A test that is still running keeps the one before. */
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
    /** Suites whose last Run included this test. */
    suiteIds: readonly string[];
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
    requestedBranchUnavailable?: true;
    /** The Project and branch the files stand on. Missing for a detached checkout and an older computer. */
    source?: DefinitionList['repoSource'];
}>;

export type QaRead<T> = Readonly<{ value: T; error?: undefined }> | Readonly<{ error: unknown; value?: undefined }>;

type QaProjectTestRead = QaRead<QaProjectTests> | Readonly<{ value: QaProjectTests; error: unknown }>;
type QaProjectCatalog = Readonly<{ value: readonly QaProject[]; checkouts?: readonly QaProject[]; incomplete?: true }>;
type QaProjectScope = Readonly<{ workspaceId?: string; branch?: string }>;

export const qaCheckoutKey = (project: QaProject) => project.checkoutKey ?? project.key;
export const qaCheckouts = ({ projects }: QaOverview): readonly QaProject[] => projects?.checkouts ?? projects?.value ?? [];

function sameCheckout(project: QaProject, prior: QaProject | undefined): boolean {
    const { target } = project;
    return target?.kind === 'machine' && prior?.target?.kind === 'machine'
        && project.workspaceId === prior.workspaceId && target.machineId === prior.target.machineId
        && target.project?.directory === prior.target.project?.directory;
}

function sourceReadInterrupted(error: unknown): boolean {
    if (!isPluginError(error)) return false;
    if (error.code === 'machine_offline' || error.code === 'machine_unreachable') return true;
    return error.data.retryable === true && (error.code === 'target_unavailable' || error.code === 'plugin_ui_action_read_failed');
}

/** Each part arrives on its own, so one slow computer never holds back the rest. A missing part is still being read. */
export type QaOverview = Readonly<{
    projects?: QaProjectCatalog & Readonly<{ error?: unknown }>;
    library?: QaRead<QaLibrary>;
    tests: ReadonlyMap<string, QaProjectTestRead>;
    serverId?: string;
    projectScoped?: true;
    /** Each Project's results arrive as soon as its checkout answers. */
    repositoryVerdicts?: ReadonlyMap<string, RepositoryVerdicts>;
}>;

export function hasCompleteProjectCatalog(overview: QaOverview): boolean {
    return overview.projects?.value !== undefined && overview.projects.incomplete !== true;
}

export const EMPTY_QA_OVERVIEW: QaOverview = Object.freeze({ tests: new Map() });

/** Worst first. */
const OUTCOMES: readonly QaOutcome[] = ['failed', 'not_set_up', 'flaky', 'not_run', 'skipped', 'passed'];

const FIRST_HISTORY_PAGE_SIZE = 8;

export const savedTestKey = (definitionId: string) => `saved:${definitionId}`;
export const repositoryTestKey = (projectKey: string, workflow: string) => `project:${projectKey}:${workflow}`;

const repositoryBranchKey = (home: string | undefined, project: string, branch: string, workflow: string) =>
    `repo:${JSON.stringify([home, project, branch, workflow])}`;

export function qaRepositoryKey(legacyKey: string, workflow: string, source: QaProjectTests['source'], home?: string): string {
    return source ? repositoryBranchKey(home, source.checkout.projectKey, source.branch, workflow) : repositoryTestKey(legacyKey, workflow);
}

function readSavedSuiteMemberSource(member: SuiteMember, home: string | undefined) {
    if (!('repositorySource' in member)) return undefined;
    const source = member.repositorySource;
    if (!source || typeof source !== 'object' || !('checkout' in source) || !source.checkout || typeof source.checkout !== 'object') return undefined;
    const { checkout } = source;
    if (!('projectKey' in checkout) || typeof checkout.projectKey !== 'string' || !('workspace' in checkout)
        || !checkout.workspace || typeof checkout.workspace !== 'object' || !('serverId' in checkout.workspace)
        || checkout.workspace.serverId !== home || !('workspaceId' in checkout.workspace)
        || typeof checkout.workspace.workspaceId !== 'string') return undefined;
    return {
        workspaceId: checkout.workspace.workspaceId,
        key: 'branch' in source && typeof source.branch === 'string'
            ? repositoryBranchKey(home, checkout.projectKey, source.branch, member.workflowRef) : undefined,
    };
}

export const isRed = (outcome: string | undefined) => outcome === 'failed' || outcome === 'not_set_up';
/** A Run that was stopped or skipped the test says nothing about it. */
const isVerdict = (outcome: QaOutcome | undefined): outcome is QaOutcome => outcome !== undefined && outcome !== 'not_run' && outcome !== 'skipped';

function readRunAddress(runId: string, result: AddressedSummary | undefined, failedStepInvocationId: string | undefined): QaVerdictRun {
    const { origin, ownerAccountId, workspaceRefId } = result ?? {};
    return { runId, ...(origin && ownerAccountId ? { origin, ownerAccountId } : {}),
        ...(workspaceRefId ? { workspaceRefId } : {}), ...(failedStepInvocationId ? { failedStepInvocationId } : {}) };
}

/** A member can run once per table row. Its worst result is the verdict for this Run. */
function visitRunVerdicts({ key, runId, keyOf }: VerdictRun, result: AddressedSummary | undefined,
    visit: (key: string, verdict: QaVerdict) => void): void {
    if (!result?.at) return;
    const { outcome, at, errorCode, failedStepTitle, failedStepInvocationId, missingControl, memberResults } = result;
    const members = new Map<string, QaVerdict>();
    const controlFailures = new Map<string, QaVerdictProblem[]>();
    let hasUnlistedRedTests = false;
    for (const member of memberResults ?? []) {
        if (!isVerdict(member.outcome)) continue;
        const address = keyOf(member.workflowRef, result, member, key);
        if (address === undefined) {
            hasUnlistedRedTests ||= isRed(member.outcome);
            continue;
        }
        const unassigned = typeof address === 'string' ? undefined : address;
        const test = typeof address === 'string' ? address : JSON.stringify([address.suiteKey, address.workspaceId, address.workflow]);
        const problem = { run: readRunAddress(runId, result, member.failedStepInvocationId ?? member.invocationId), outcome: member.outcome,
            errorCode: member.errorCode, failedStepTitle: member.failedStepTitle, missingControl: member.missingControl, memberAt: member.at };
        if (member.missingControl && isRed(member.outcome)) {
            const failures = controlFailures.get(test);
            if (failures) failures.push(problem);
            else controlFailures.set(test, [problem]);
        }
        const known = members.get(test);
        if (known && OUTCOMES.indexOf(known.outcome) <= OUTCOMES.indexOf(member.outcome)) continue;
        members.set(test, { ...problem, at, redTests: [], ...(unassigned ? { unassigned } : {}) });
    }
    for (const [test, verdict] of members) {
        const failures = controlFailures.get(test);
        visit(test, failures ? { ...verdict, controlFailures: failures } : verdict);
    }
    if (isVerdict(outcome)) visit(key, { run: readRunAddress(runId, result, failedStepInvocationId), at, outcome, errorCode, failedStepTitle, missingControl,
        redTests: [...members].flatMap(([test, verdict]) => isRed(verdict.outcome) ? [{ key: test, outcome: verdict.outcome }] : []),
        ...(hasUnlistedRedTests ? { hasUnlistedRedTests: true } : {}) });
}

/** Keep the newest addressed result for a test by the Run's finish time. */
export function includeQaResults(byKey: Map<string, QaVerdict>, key: string, latest: QaVerdict): void {
    const known = byKey.get(key);
    if (!known || Date.parse(latest.at) > Date.parse(known.at)) byKey.set(key, latest);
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

/** Read current membership in Run order. A repository Run can settle at any position in that order. */
async function readVerdicts(input: Readonly<{
    hostApi: QaHostApi;
    signal: AbortSignal;
    catalog: string;
    sourceKeys: ReadonlySet<string>;
    cards: readonly CardRun[];
    previous?: QaVerdicts;
    retainOnInterruption?: true;
    list: (selection: HistorySelection) => Promise<HistoryPage>;
    publish: (verdicts: QaVerdicts, cards: ReadonlyMap<string, AddressedSummary>, error?: unknown) => void;
}>): Promise<void> {
    const { hostApi, signal, cards, list, publish, sourceKeys, catalog } = input;
    const sourceCount = sourceKeys.size;
    signal.throwIfAborted();
    const going = sourceCount > 0 ? await readSource(() => list(GOING_RUN_SELECTION)) : undefined;
    let retain = going?.value !== undefined && going.value.nextCursor === undefined
        && going.value.runs.every(run => run.visibleTeamId === null);
    let reusable = retain && input.previous?.complete && input.previous.history?.catalog === catalog
        ? input.previous.history : undefined;
    const settledVerdicts = new Map<string, RunVerdicts>();
    const byKey = new Map<string, QaVerdict>();
    const cardResults = new Map<string, AddressedSummary>();
    let cursor: RunList['nextCursor'];
    let first = true;
    let sourcesSeen = 0;
    const record = (key: string, verdict: QaVerdict) => {
        if (!byKey.has(key) && sourceKeys.has(key)) sourcesSeen += 1;
        includeQaResults(byKey, key, verdict);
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
        const oldestFinish = sourcesSeen === sourceCount && byKey.size > 0
            ? [...byKey.values()].reduce((oldest, { at }) => Math.min(oldest, Date.parse(at)), Infinity)
            : undefined;
        const candidates = oldestFinish === undefined ? listed
            : listed.filter(({ finishedAt }) => finishedAt == null || Date.parse(finishedAt) > oldestFinish);
        if (first) for (const card of cards) {
            const result = card.settled ? reusable?.settledCards.get(card.runId) : undefined;
            if (result) cardResults.set(card.runId, result);
        }
        const { read, error } = await readResults(hostApi, [
            ...(first ? cards.flatMap(({ runId }) => cardResults.has(runId) ? [] : [runId]) : []),
            ...candidates.flatMap(({ runId, workflowCustodyState }) => cardResults.has(runId)
                || (workflowCustodyState === 'settled' && reusable?.settledVerdicts.has(runId)) ? [] : [runId]),
        ], signal);
        if (first) {
            for (const card of cards) {
                const result = read.get(card.runId) ?? cardResults.get(card.runId);
                if (!result) continue;
                cardResults.set(card.runId, result);
                // Membership decides which results are visible as pages arrive. Cards
                // supply the available result if the Home cannot list settled Runs.
                if (card.settled && page.error !== undefined) visitRunVerdicts(card, result, record);
            }
            first = false;
        }
        for (const run of candidates) {
            const { runId, workflowCustodyState } = run;
            const settled = workflowCustodyState === 'settled';
            let verdicts = settled ? reusable?.settledVerdicts.get(runId) : undefined;
            if (!verdicts) {
                const result = read.get(runId) ?? cardResults.get(runId);
                if (!result) continue;
                const projected: Array<readonly [string, QaVerdict]> = [];
                visitRunVerdicts(run, result, (key, verdict) => projected.push([key, verdict]));
                verdicts = projected;
            }
            if (retain && settled) settledVerdicts.set(runId, verdicts);
            for (const [key, verdict] of verdicts) record(key, verdict);
        }
        cursor = page.value?.nextCursor;
        const pageFailure = page.error ?? error;
        const failure = going?.error ?? pageFailure;
        // An older Run that overlaps an entire page of newer Runs can fall beyond this stop.
        const done = cursor === undefined || (oldestFinish !== undefined && candidates.length === 0);
        const complete = done && failure === undefined;
        let history: HistoryRead | undefined = complete && retain && settledVerdicts.size > 0 ? {
            catalog, settledVerdicts,
            settledCards: new Map(cards.flatMap(({ runId, settled }) => {
                const result = cardResults.get(runId);
                return settled && result ? [[runId, result] as const] : [];
            })),
        } : undefined;
        // During a refresh, keep the previous answer visible until current membership has been read.
        if (reusable && !done && failure === undefined) continue;
        const visible = new Map(byKey);
        const previous = input.previous;
        if (input.retainOnInterruption && retain && previous?.history?.catalog === catalog
            && sourceReadInterrupted(page.error) && (error === undefined || sourceReadInterrupted(error))) {
            for (const [key, verdict] of previous.byKey) includeQaResults(visible, key, verdict);
            history = previous.history;
        }
        publish({ byKey: visible, complete, ...(history ? { history } : {}) }, cardResults, failure);
        if (done || pageFailure !== undefined) return;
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

async function readProjects(hostApi: QaHostApi, serverId: string, signal: AbortSignal,
    scope: QaProjectScope | undefined): Promise<QaProjectCatalog> {
    const page = ProjectsListOutputV1Schema.parse(await hostApi.executeAction('projects.list', { serverId }, { signal }));
    type Row = (typeof page.items)[number];
    const rank = (row: Row) => (row.machineId ? 4 : 0) + (row.reachable === false ? 0 : 2) + (row.sourceId ? 1 : 0);
    const groups = new Map<string, Map<string, Row>>();
    for (const row of page.items) {
        const { workspaceId } = row.workspaceAddress;
        if (!row.listed || row.hidden || (scope && workspaceId !== scope.workspaceId)) continue;
        const key = row.project.projectKey;
        const rows = groups.get(key) ?? new Map<string, Row>();
        groups.set(key, rows);
        const current = rows.get(workspaceId);
        if (!current || rank(row) > rank(current)) rows.set(workspaceId, row);
    }
    const projects: QaProject[] = [];
    const checkouts: QaProject[] = [];
    for (const rows of groups.values()) {
        const ranked = [...rows.values()].sort((left, right) => rank(right) - rank(left));
        ranked.forEach(({ project, label, rootPath, machineId, reachable, workspaceAddress }, index) => {
            const { workspaceId } = workspaceAddress;
            const checkout: QaProject = {
                key: project.projectKey, label: projectLabel(label, rootPath), workspaceId,
                ...(index === 0 ? {} : { checkoutKey: JSON.stringify([project.projectKey, workspaceId]) }),
                offline: reachable === false,
                ...(machineId ? { target: { kind: 'machine', machineId,
                    project: { machineId, directory: rootPath, workspaceRefId: workspaceId } } } : {}),
            };
            checkouts.push(checkout);
            if (index === 0) projects.push(checkout);
        });
    }
    return { value: projects, ...(checkouts.length > projects.length ? { checkouts } : {}),
        ...(page.truncated || page.coverage !== 'complete' || (scope && projects.length === 0) ? { incomplete: true } : {}) };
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
            if (purpose) definitions.push({ ...definition, purpose, suiteIds: [] });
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
    const keyOf: VerdictSource['keyOf'] = (ref, { workspaceRefId }, member, suiteKey) => {
        if (savedIds.has(ref)) return savedTestKey(ref);
        if (!ref.startsWith('repo:')) return undefined;
        const source = readSavedSuiteMemberSource(member, serverId);
        return source?.key ?? { suiteKey, workflow: ref, workspaceId: source?.workspaceId ?? workspaceRefId };
    };
    let cardFacts: Pick<QaLibrary, 'definitions' | 'needsYou'> | undefined;
    await readVerdicts({
        hostApi, signal, previous, sourceKeys: new Set(sourceArtifactIds.map(savedTestKey)),
        catalog: JSON.stringify([serverId, definitions.map(({ definitionId, purpose }) => [definitionId, purpose]).sort()]),
        cards: [...summaries.values()].flatMap(({ sourceArtifactId, lastRun }) => lastRun
            ? [{ key: savedTestKey(sourceArtifactId), keyOf, runId: lastRun.runId, settled: lastRun.workflowCustodyState === 'settled' }] : []),
        list: async selection => {
            const page = await hostApi.executeAction('workflow.run.list', {
                ...selection, sourceArtifactIds,
            }, { signal });
            return { nextCursor: page.nextCursor, runs: page.runs.flatMap(({ id, sourceArtifactId, visibleTeamId, workflowCustodyState, finishedAt }) =>
                sourceArtifactId ? [{ key: savedTestKey(sourceArtifactId), keyOf, runId: id, visibleTeamId, workflowCustodyState, finishedAt }] : []) };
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
    const suiteIdsByMember = new Map<string, string[]>();
    for (const { sourceArtifactId: suiteId, lastRun } of summaries.values()) {
        if (!lastRun) continue;
        const members = new Set(results.get(lastRun.runId)?.memberResults?.map(({ workflowRef }) => workflowRef));
        for (const member of members) {
            const suiteIds = suiteIdsByMember.get(member);
            if (suiteIds) suiteIds.push(suiteId);
            else suiteIdsByMember.set(member, [suiteId]);
        }
    }

    const needsYou: QaLibrary['needsYou'][number][] = [];
    const withRuns = definitions.map((found): QaSavedDefinition => {
        const definition = { ...found, suiteIds: suiteIdsByMember.get(found.definitionId) ?? [] };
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
        publish({ byKey: new Map(), complete: !truncated });
        return;
    }
    if (!source) {
        publish({ byKey: previous?.byKey ?? new Map(), complete: false });
        return;
    }
    const called = new Set(definitions.map(definition => definition.workflow));
    const keyOf = (ref: string) => called.has(ref) ? qaRepositoryKey(key, ref, source, serverId)
        : ref.includes(':') ? undefined : savedTestKey(ref);
    const files = definitions.map(({ workflow, purpose }) => ({
        key: qaRepositoryKey(key, workflow, source, serverId),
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
    await readVerdicts({
        hostApi, signal, previous, sourceKeys: new Set(files.map(file => file.key)), cards,
        retainOnInterruption: cardRead.error === undefined || sourceReadInterrupted(cardRead.error) ? true : undefined,
        catalog: JSON.stringify([serverId, source.checkout.projectKey, source.branch,
            files.map(({ purpose, asked }) => JSON.stringify([asked.normalizedRef, purpose])).sort()]),
        list: async selection => {
            const page = await hostApi.executeAction('workflow.run.list', {
                ...selection, repositoryWorkflows,
            }, { signal });
            return { nextCursor: page.nextCursor, runs: page.runs.flatMap(({ id, visibleTeamId, workflowCustodyState, finishedAt }) => {
                const index = page.repositoryWorkflowIndexByRunId?.[id];
                const source = index === undefined ? undefined : files[index];
                return source ? [{ key: source.key, keyOf: source.keyOf, runId: id, visibleTeamId, workflowCustodyState, finishedAt }] : [];
            }) };
        },
        publish: (verdicts, _results, historyError) => {
            const runSummariesError = cardRead.error ?? (historyUnsupported(historyError) ? undefined : historyError);
            publish({ ...verdicts, complete: !truncated && verdicts.complete && cardRead.error === undefined,
                ...(runSummariesError === undefined ? {} : { runSummariesError }) });
        },
    });
}

/** Reads every part once and reports each as it settles. `previous` stays shown until its part has a new answer. */
export async function readQaOverview(input: Readonly<{
    hostApi: QaHostApi;
    /** The Home and Account this page is open for. */
    serverId?: string;
    active: boolean;
    projectScope?: QaProjectScope;
    signal: AbortSignal;
    previous?: QaOverview;
    onChange: (overview: QaOverview) => void;
}>): Promise<void> {
    const { hostApi, serverId, signal, projectScope } = input;
    if (!input.active || signal.aborted) return;
    let overview: QaOverview = { ...input.previous ?? EMPTY_QA_OVERVIEW, ...(serverId === undefined ? {} : { serverId }),
        ...(projectScope ? { projectScoped: true } : {}) };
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
            const catalog: QaRead<QaProjectCatalog> = serverId === undefined ? { value: { value: [] } }
                : await readSource(() => readProjects(hostApi, serverId, signal, projectScope));
            if (!catalog.value) {
                const previous = sourceReadInterrupted(catalog.error) ? overview.projects : undefined;
                settle({
                    projects: { ...previous, value: previous?.value ?? [], error: catalog.error, incomplete: true },
                    ...(previous === undefined ? { tests: new Map(), repositoryVerdicts: new Map() } : {}),
                });
                return;
            }
            const projects = catalog.value;
            const listed = projects.checkouts ?? projects.value;
            const priorProjects = new Map(qaCheckouts(overview).map(project => [JSON.stringify([project.key, project.workspaceId]), project]));
            const retainedTests = new Map<string, QaProjectTestRead>();
            const retainedVerdicts = new Map<string, RepositoryVerdicts>();
            const previousVerdicts = new Map<string, RepositoryVerdicts>();
            for (const project of listed) {
                const prior = priorProjects.get(JSON.stringify([project.key, project.workspaceId]));
                if (!prior || !sameCheckout(project, prior)) continue;
                const tests = overview.tests.get(qaCheckoutKey(prior));
                const verdicts = overview.repositoryVerdicts?.get(qaCheckoutKey(prior));
                if (tests) retainedTests.set(qaCheckoutKey(project), tests);
                if (verdicts) retainedVerdicts.set(qaCheckoutKey(project), verdicts);
                const previous = input.previous?.repositoryVerdicts?.get(qaCheckoutKey(prior));
                if (previous) previousVerdicts.set(qaCheckoutKey(project), previous);
            }
            settle({ projects, tests: retainedTests, repositoryVerdicts: retainedVerdicts });
            await Promise.all(listed.map(async project => {
                const key = qaCheckoutKey(project);
                const tests = await readSource(() => readProjectTests(hostApi, project, signal));
                if (signal.aborted) return;
                const currentTests = new Map(overview.tests);
                const old = currentTests.get(key)?.value;
                if (!tests.value) {
                    if (old && sourceReadInterrupted(tests.error)) {
                        settle({ tests: currentTests.set(key, { value: old, error: tests.error }) });
                    } else {
                        const repositoryVerdicts = new Map(overview.repositoryVerdicts);
                        repositoryVerdicts.delete(key);
                        settle({ tests: currentTests.set(key, tests), repositoryVerdicts });
                    }
                    return;
                }
                const source = tests.value.source;
                const sameSource = source?.branch === old?.source?.branch
                    && source?.checkout.projectKey === old?.source?.checkout.projectKey;
                const branchUnavailable = projectScope?.branch !== undefined && source?.branch !== projectScope.branch;
                const repositoryVerdicts = new Map(overview.repositoryVerdicts);
                if (!sameSource || branchUnavailable) repositoryVerdicts.delete(key);
                const previous = sameSource && !branchUnavailable ? previousVerdicts.get(key) : undefined;
                settle({ tests: currentTests.set(key, branchUnavailable ? { value: { ...tests.value, definitions: [], requestedBranchUnavailable: true } } : tests),
                    repositoryVerdicts });
                if (branchUnavailable) return;
                const publish = (value: RepositoryVerdicts) =>
                    settle({ repositoryVerdicts: new Map(overview.repositoryVerdicts).set(key, value) });
                const { error } = await readSource(() => readRepositoryVerdicts(hostApi, key, tests.value, serverId, signal, previous, publish));
                if (error !== undefined) publish({ byKey: new Map(), complete: false, runSummariesError: error });
            }));
        })(),
    ]);
}
