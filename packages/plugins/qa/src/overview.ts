import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ProjectsListOutputV1Schema, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { isPluginUiAccessDeniedCode } from '@happier-dev/plugin-ui/actionSettlement';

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
    settledVerdicts: ReadonlyMap<string, RunVerdicts>;
    settledCards: ReadonlyMap<string, AddressedSummary>;
}>;
type RunState = RunList['runs'][number]['state'];
type CardRun = VerdictRun & Readonly<{ state: RunState; settled: boolean }>;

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
    /** From a card, an earlier reading, or beyond a gap in the current finish order. */
    outsideReadOrder?: true;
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
    catalog?: string;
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

type QaCatalogRead<T> = QaRead<T> | Readonly<{ value: T; error: unknown }>;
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

function sourceReadRefused(error: unknown): boolean {
    if (!isPluginError(error)) return false;
    const status = error.data.failureCause?.httpStatus;
    return status === 401 || status === 403 || isPluginUiAccessDeniedCode(error.code)
        || error.code === 'sign_in_required' || error.code === 'action_account_scope_changed';
}

function keepEarlier<T>(value: T | undefined, complete: boolean, error: unknown): T | undefined {
    return complete || sourceReadRefused(error) ? undefined : value;
}

/** Each part arrives on its own, so one slow computer never holds back the rest. A missing part is still being read. */
export type QaOverview = Readonly<{
    /** Parts are still being read, so what is missing now isn't known to stay missing. */
    reading?: true;
    /** Passes already shown in this mount, while a refresh checks for newer results or retains earlier ones. */
    confirmedPasses?: ReadonlyMap<string, string>;
    projects?: QaProjectCatalog & Readonly<{ error?: unknown }>;
    library?: QaCatalogRead<QaLibrary>;
    tests: ReadonlyMap<string, QaCatalogRead<QaProjectTests>>;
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

function outsideOrder(verdict: QaVerdict): QaVerdict {
    return verdict.outsideReadOrder ? verdict : { ...verdict, outsideReadOrder: true };
}

function mergeOutsideOrder(visible: Map<string, QaVerdict>, verdicts: ReadonlyMap<string, QaVerdict>): void {
    for (const [key, verdict] of verdicts) includeQaResults(visible, key, outsideOrder(verdict));
}

function keptVerdicts(earlier: RepositoryVerdicts): RepositoryVerdicts {
    const byKey = new Map<string, QaVerdict>();
    mergeOutsideOrder(byKey, earlier.byKey);
    return { ...earlier, complete: false, byKey };
}

const GOING_RUN_SELECTION = {
    projection: 'membership',
    states: ['queued', 'claimed', 'running', 'pause_requested', 'paused', 'interrupted', 'waiting_for_review'],
} satisfies HistorySelection;

const FINISHED_VERDICT_STATES = ['succeeded', 'failed'] as const satisfies readonly RunState[];

export function isFinishedQaRunState(state: RunState): state is typeof FINISHED_VERDICT_STATES[number] {
    return FINISHED_VERDICT_STATES.some(finished => finished === state);
}

function finishedRunSelection(cursor: string | undefined): HistorySelection & { order: 'finished_at' } {
    return {
        projection: 'membership',
        states: [...FINISHED_VERDICT_STATES],
        order: 'finished_at',
        ...(cursor === undefined ? { limit: FIRST_HISTORY_PAGE_SIZE } : { cursor }),
    };
}

function historyUnsupported(error: unknown): boolean {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    return cause?.httpStatus === 400 && cause.errorCode === 'invalid-params';
}

function ownSourceMilestone() {
    let finish!: () => void;
    let reached = false;
    const ready = new Promise<void>(resolve => { finish = resolve; });
    return { ready, reached: () => reached, publish: () => { reached = true; finish(); } };
}

type OwnSourceMilestone = ReturnType<typeof ownSourceMilestone>;
type OtherGroup = Readonly<{
    ownSources: OwnSourceMilestone;
    testKeys: () => readonly string[];
}>;
type HistoryJoin = Readonly<{
    ownSources: OwnSourceMilestone;
    other: OtherGroup;
    joined: Map<string, QaVerdict>;
}>;

/** Read the newest finished verdicts for the catalog. */
async function readVerdicts(input: Readonly<{
    hostApi: QaHostApi;
    signal: AbortSignal;
    catalog: string;
    sourceKeys: ReadonlySet<string>;
    join: HistoryJoin;
    hasSuites: boolean;
    cards: readonly CardRun[];
    previous?: QaVerdicts;
    sourceError?: unknown;
    truncated?: boolean;
    list: (selection: HistorySelection) => Promise<HistoryPage>;
    publish: (verdicts: QaVerdicts, cards: ReadonlyMap<string, AddressedSummary>, error?: unknown) => void;
}>): Promise<void> {
    const { hostApi, signal, cards, list, publish, sourceKeys, catalog, join, hasSuites } = input;
    const sourceCount = sourceKeys.size;
    signal.throwIfAborted();
    const going = sourceCount > 0 ? await readSource(() => list(GOING_RUN_SELECTION)) : undefined;
    let retain = going?.value !== undefined && going.value.nextCursor === undefined
        && going.value.runs.every(run => run.visibleTeamId === null);
    const catalogRefusal = [input.sourceError, going?.error].find(sourceReadRefused);
    const earlier = input.previous;
    let reusable = retain && earlier?.complete && earlier.catalog === catalog && catalogRefusal === undefined ? earlier.history : undefined;
    const settledVerdicts = new Map<string, RunVerdicts>();
    const byKey = new Map<string, QaVerdict>();
    const cardResults = new Map<string, AddressedSummary>();
    const cardVerdicts = new Map<string, QaVerdict>();
    let cursor: RunList['nextCursor'];
    let first = true;
    let sourcesSeen = 0;
    let otherKeys: readonly string[] | undefined;
    const record = (key: string, verdict: QaVerdict, inReadOrder: boolean) => {
        if (!byKey.has(key) && sourceKeys.has(key)) sourcesSeen += 1;
        includeQaResults(byKey, key, inReadOrder ? verdict : outsideOrder(verdict));
        includeQaResults(join.joined, key, verdict);
    };
    const mayHaveNewerMembers = (finishedAt: string | undefined) => {
        const finish = finishedAt === undefined ? Infinity : Date.parse(finishedAt);
        return otherKeys?.some(key => {
            const verdict = join.joined.get(key);
            // Equal finish times can straddle portions and pages.
            return !verdict || !(Date.parse(verdict.at) > finish);
        }) ?? false;
    };
    const readPortion = async (runs: HistoryPage['runs'], allowCards: boolean): Promise<unknown> => {
        const firstCards = first && allowCards ? cards : [];
        for (const card of firstCards) {
            const result = card.settled ? reusable?.settledCards.get(card.runId) : undefined;
            if (result) cardResults.set(card.runId, result);
        }
        const { read, error } = await readResults(hostApi, [
            ...firstCards.flatMap(({ runId }) => cardResults.has(runId) ? [] : [runId]),
            ...runs.flatMap(({ runId, workflowCustodyState }) => cardResults.has(runId)
                || (workflowCustodyState === 'settled' && reusable?.settledVerdicts.has(runId)) ? [] : [runId]),
        ], signal);
        for (const card of firstCards) {
            const result = read.get(card.runId) ?? cardResults.get(card.runId);
            if (!result) continue;
            cardResults.set(card.runId, result);
            if (isFinishedQaRunState(card.state)) visitRunVerdicts(card, result, (key, verdict) => includeQaResults(cardVerdicts, key, verdict));
        }
        first = false;
        let inReadOrder = true;
        for (const run of runs) {
            const { runId, workflowCustodyState } = run;
            const settled = workflowCustodyState === 'settled';
            let verdicts = settled ? reusable?.settledVerdicts.get(runId) : undefined;
            if (!verdicts) {
                const result = read.get(runId) ?? cardResults.get(runId);
                if (!result) {
                    // A failed read can leave a missing newer result ahead of an older pass.
                    if (error !== undefined) inReadOrder = false;
                    continue;
                }
                const projected: Array<readonly [string, QaVerdict]> = [];
                visitRunVerdicts(run, result, (key, verdict) => projected.push([key, verdict]));
                verdicts = projected;
            }
            if (retain && settled) settledVerdicts.set(runId, verdicts);
            for (const [key, verdict] of verdicts) record(key, verdict, inReadOrder);
        }
        return error;
    };

    do {
        signal.throwIfAborted();
        let page: QaRead<HistoryPage> = { value: { runs: [] } };
        if (sourceCount > 0) {
            page = going?.error !== undefined && historyUnsupported(going.error)
                ? { error: going.error }
                : await readSource(() => list(finishedRunSelection(cursor)));
        }
        const listed = page.value?.runs ?? [];
        const listRefusal = catalogRefusal ?? (sourceReadRefused(page.error) ? page.error : undefined);
        if (listRefusal !== undefined) reusable = undefined;
        if (listed.some(run => run.visibleTeamId !== null)) {
            retain = false;
            reusable = undefined;
        }
        // Undated Runs are at the end of the finished order and have no verdict.
        const undated = listed.findIndex(run => run.finishedAt === null);
        const dated = undated === -1 ? listed : listed.slice(0, undated);
        const portionSize = otherKeys === undefined ? Math.max(1, dated.length) : FIRST_HISTORY_PAGE_SIZE;
        let error: unknown;
        let stopped = false;
        for (let offset = 0; offset === 0 || offset < dated.length; offset += portionSize) {
            signal.throwIfAborted();
            const portion = dated.slice(offset, offset + portionSize);
            error = await readPortion(portion, listRefusal === undefined);
            if (error !== undefined) break;
            if (otherKeys !== undefined && !mayHaveNewerMembers(portion.at(-1)?.finishedAt ?? undefined)) {
                stopped = true;
                break;
            }
        }
        cursor = page.value?.nextCursor;
        const pageFailure = page.error ?? error;
        const refusal = listRefusal ?? (sourceReadRefused(error) ? error : undefined);
        const failure = refusal ?? input.sourceError ?? going?.error ?? pageFailure;
        const publishPage = (done: boolean) => {
            const complete = done && failure === undefined && input.truncated !== true;
            const history: HistoryRead | undefined = complete && retain && settledVerdicts.size > 0 ? {
                settledVerdicts,
                settledCards: new Map(cards.flatMap(({ runId, settled }) => {
                    const result = cardResults.get(runId);
                    return settled && result ? [[runId, result] as const] : [];
                })),
            } : undefined;
            const visible = new Map(byKey);
            if (!complete && refusal === undefined) mergeOutsideOrder(visible, cardVerdicts);
            const kept = keepEarlier(earlier, complete, failure);
            if (kept) mergeOutsideOrder(visible, kept.byKey);
            publish({ byKey: visible, complete, catalog, ...(history ? { history } : {}) }, cardResults, failure);
        };
        if (stopped || undated !== -1 || cursor === undefined) {
            publishPage(true);
            return;
        }
        if (pageFailure !== undefined) {
            publishPage(false);
            return;
        }
        if (otherKeys === undefined && sourcesSeen === sourceCount) {
            if (!hasSuites) {
                publishPage(true);
                return;
            }
            if (!join.other.ownSources.reached()) {
                publishPage(false);
                join.ownSources.publish();
                await join.other.ownSources.ready;
                signal.throwIfAborted();
            } else {
                join.ownSources.publish();
            }
            otherKeys = join.other.testKeys();
            if (!mayHaveNewerMembers(dated.at(-1)?.finishedAt ?? undefined)) {
                publishPage(true);
                return;
            }
        }
        publishPage(false);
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

type QaProjectList = Readonly<{ catalog: QaProjectCatalog; listed: ReadonlySet<string> }>;

async function readProjects(hostApi: QaHostApi, serverId: string, signal: AbortSignal,
    scope: QaProjectScope | undefined, previous: QaOverview): Promise<QaProjectList> {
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
    const incomplete = page.truncated || page.coverage !== 'complete' || (scope !== undefined && groups.size === 0);
    const listed = new Set<string>();
    const checkoutsByProject = new Map<string, QaProject[]>();
    for (const [key, rows] of groups) {
        const ranked = [...rows.values()].sort((left, right) => rank(right) - rank(left));
        checkoutsByProject.set(key, ranked.map(({ label, rootPath, machineId, reachable, workspaceAddress }): QaProject => {
            const { workspaceId } = workspaceAddress;
            listed.add(workspaceId);
            return { key, label: projectLabel(label, rootPath), workspaceId, offline: reachable === false,
                ...(machineId ? { target: { kind: 'machine', machineId,
                    project: { machineId, directory: rootPath, workspaceRefId: workspaceId } } } : {}) };
        }));
    }
    const kept = keepEarlier(qaCheckouts(previous), !incomplete, undefined);
    if (kept?.length) {
        // An explicitly hidden or unlisted workspace was answered. Keep only omitted workspaces.
        const observed = new Set(page.items.map(row => row.workspaceAddress.workspaceId));
        for (const { checkoutKey: _checkoutKey, ...checkout } of kept) {
            if (observed.has(checkout.workspaceId) || (scope && checkout.workspaceId !== scope.workspaceId)) continue;
            const siblings = checkoutsByProject.get(checkout.key);
            if (siblings) siblings.push(checkout);
            else checkoutsByProject.set(checkout.key, [checkout]);
        }
    }
    const projects: QaProject[] = [];
    const checkouts: QaProject[] = [];
    for (const siblings of checkoutsByProject.values()) {
        siblings.forEach((checkout, index) => {
            if (index === 0) projects.push(checkout);
            checkouts.push(index === 0 ? checkout : { ...checkout, checkoutKey: JSON.stringify([checkout.key, checkout.workspaceId]) });
        });
    }
    return { listed, catalog: { value: projects, ...(checkouts.length > projects.length ? { checkouts } : {}),
        ...(incomplete ? { incomplete: true } : {}) } };
}

async function readLibrary(hostApi: QaHostApi, serverId: string | undefined, signal: AbortSignal,
    previous: QaVerdicts | undefined, join: HistoryJoin, setTestKeys: (keys: readonly string[]) => void,
    publish: (library: QaLibrary) => void): Promise<void> {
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

    setTestKeys(definitions.filter(({ purpose }) => purpose === 'test').map(({ definitionId }) => savedTestKey(definitionId)));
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
        hostApi, signal, previous, sourceError: summaryRead.error, sourceKeys: new Set(sourceArtifactIds.map(savedTestKey)),
        join, hasSuites: definitions.some(({ purpose }) => purpose === 'suite'),
        catalog: JSON.stringify([serverId, definitions.map(({ definitionId, purpose }) => [definitionId, purpose]).sort()]),
        cards: [...summaries.values()].flatMap(({ sourceArtifactId, lastRun }) => lastRun
            ? [{ key: savedTestKey(sourceArtifactId), keyOf, runId: lastRun.runId, state: lastRun.state, settled: lastRun.workflowCustodyState === 'settled' }] : []),
        list: async selection => {
            const page = await hostApi.executeAction('workflow.run.list', {
                ...selection, sourceArtifactIds,
            }, { signal });
            return { nextCursor: page.nextCursor, runs: page.runs.flatMap(({ id, sourceArtifactId, visibleTeamId, workflowCustodyState, finishedAt }) =>
                sourceArtifactId ? [{ key: savedTestKey(sourceArtifactId), keyOf, runId: id, visibleTeamId, workflowCustodyState, finishedAt }] : []) };
        },
        publish: (verdicts, results, runSummariesError) => {
            const facts = sourceReadRefused(runSummariesError)
                ? projectLibraryCards(definitions, new Map(), new Map())
                : cardFacts ??= projectLibraryCards(definitions, summaries, results);
            publish({ ...facts, verdicts,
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
        const { outcome, failedStepTitle } = summary.lastRun && isFinishedQaRunState(summary.lastRun.state)
            ? result ?? {} : {};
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
    serverId: string | undefined, signal: AbortSignal, previous: RepositoryVerdicts | undefined, join: HistoryJoin,
    publish: (verdicts: RepositoryVerdicts) => void): Promise<void> {
    const { definitions, source, truncated } = tests;
    if (definitions.length === 0) {
        publish({ byKey: keepEarlier(previous, !truncated, undefined)?.byKey ?? new Map(), complete: !truncated });
        return;
    }
    if (!source) {
        publish({ byKey: new Map(), complete: false });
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
            return run ? [{ key, keyOf, runId: run.runId, state: run.state, settled: true }] : [];
        });
    });
    const cards = cardRead.value ?? [];
    await readVerdicts({
        hostApi, signal, previous, sourceKeys: new Set(files.map(file => file.key)), cards,
        join, hasSuites: definitions.some(({ purpose }) => purpose === 'suite'),
        sourceError: cardRead.error, truncated,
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
            const runSummariesError = historyUnsupported(historyError) ? undefined : historyError;
            publish({ ...verdicts,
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
    confirmedPasses?: QaOverview['confirmedPasses'];
    onChange: (overview: QaOverview) => void;
}>): Promise<void> {
    const { hostApi, serverId, signal, projectScope } = input;
    if (!input.active || signal.aborted) return;
    const priorOverview = input.previous?.serverId === serverId ? input.previous : undefined;
    let overview: QaOverview = { ...priorOverview ?? EMPTY_QA_OVERVIEW, ...(serverId === undefined ? {} : { serverId }),
        ...(projectScope ? { projectScoped: true } : {}) };
    const settle = (next: Partial<QaOverview>) => {
        if (signal.aborted) return;
        overview = { ...overview, ...next };
        input.onChange(overview);
    };
    const library = overview.library?.value;
    settle({
        reading: true, confirmedPasses: priorOverview && input.confirmedPasses,
        ...(library ? { library: { ...overview.library, value: { ...library, verdicts: keptVerdicts(library.verdicts) } } } : {}),
        ...(overview.repositoryVerdicts ? { repositoryVerdicts: new Map([...overview.repositoryVerdicts]
            .map(([key, result]) => [key, keptVerdicts(result)])) } : {}),
    });
    const joined = new Map<string, QaVerdict>();
    let savedKeys: readonly string[] = [];
    const saved: OtherGroup = { ownSources: ownSourceMilestone(), testKeys: () => savedKeys };
    const repository: OtherGroup = {
        ownSources: ownSourceMilestone(),
        testKeys: () => Array.from(new Set([...overview.tests].flatMap(([key, read]) =>
            read.value?.definitions.flatMap(({ workflow, purpose }) =>
                purpose === 'test' ? [qaRepositoryKey(key, workflow, read.value?.source, serverId)] : []) ?? []))),
    };
    await Promise.all([
        readSource(() => readLibrary(hostApi, serverId, signal, priorOverview?.library?.value?.verdicts,
            { ownSources: saved.ownSources, other: repository, joined }, keys => { savedKeys = keys; },
            value => settle({ library: { value } }))).then(({ error }) => {
            if (error === undefined) return;
            const value = keepEarlier(overview.library?.value, false, error);
            if (value) savedKeys = value.definitions
                .filter(({ purpose }) => purpose === 'test').map(({ definitionId }) => savedTestKey(definitionId));
            settle({ library: value ? { value, error } : { error } });
        }).finally(saved.ownSources.publish),
        (async () => {
            const catalog: QaRead<QaProjectList> = serverId === undefined ? { value: { catalog: { value: [] }, listed: new Set() } }
                : await readSource(() => readProjects(hostApi, serverId, signal, projectScope, overview));
            if (!catalog.value) {
                const previous = keepEarlier(overview.projects, false, catalog.error);
                settle({
                    projects: { ...previous, value: previous?.value ?? [], error: catalog.error, incomplete: true },
                    ...(previous === undefined ? { tests: new Map(), repositoryVerdicts: new Map() } : {}),
                });
                return;
            }
            const { catalog: projects, listed } = catalog.value;
            const available = projects.checkouts ?? projects.value;
            const priorProjects = new Map(qaCheckouts(overview).map(project => [JSON.stringify([project.key, project.workspaceId]), project]));
            const retainedTests = new Map<string, QaCatalogRead<QaProjectTests>>();
            const retainedVerdicts = new Map<string, RepositoryVerdicts>();
            const previousVerdicts = new Map<string, RepositoryVerdicts>();
            for (const project of available) {
                const prior = priorProjects.get(JSON.stringify([project.key, project.workspaceId]));
                if (!prior || !sameCheckout(project, prior)) continue;
                const tests = overview.tests.get(qaCheckoutKey(prior));
                const verdicts = overview.repositoryVerdicts?.get(qaCheckoutKey(prior));
                if (tests) retainedTests.set(qaCheckoutKey(project), tests);
                if (verdicts) retainedVerdicts.set(qaCheckoutKey(project), verdicts);
                const previous = priorOverview?.repositoryVerdicts?.get(qaCheckoutKey(prior));
                if (previous) previousVerdicts.set(qaCheckoutKey(project), previous);
            }
            settle({ projects, tests: retainedTests, repositoryVerdicts: retainedVerdicts });
            const checkouts = available.filter(({ workspaceId }) => listed.has(workspaceId))
                .map(project => ({ project, ownSources: ownSourceMilestone() }));
            const ready = Promise.all(checkouts.map(({ ownSources }) => ownSources.ready)).then(repository.ownSources.publish);
            const reads = checkouts.map(({ project, ownSources }) => (async () => {
                const key = qaCheckoutKey(project);
                const tests = await readSource(() => readProjectTests(hostApi, project, signal));
                if (signal.aborted) return;
                const currentTests = new Map(overview.tests);
                const old = currentTests.get(key)?.value;
                if (!tests.value) {
                    const kept = keepEarlier(old, false, tests.error);
                    if (kept) {
                        settle({ tests: currentTests.set(key, { value: kept, error: tests.error }) });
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
                const { error } = await readSource(() => readRepositoryVerdicts(hostApi, key, tests.value, serverId, signal,
                    previous, { ownSources, other: saved, joined }, publish));
                if (error !== undefined) {
                    const kept = keepEarlier(overview.repositoryVerdicts?.get(key), false, error);
                    publish({ byKey: kept?.byKey ?? new Map(), complete: false, runSummariesError: error });
                }
            })().finally(ownSources.publish));
            await Promise.all([ready, ...reads]);
        })().finally(repository.ownSources.publish),
    ]);
    settle({ reading: undefined });
}
