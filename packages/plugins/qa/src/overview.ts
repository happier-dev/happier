import { ProjectsListOutputV1Schema, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';

type ActionOptions = NonNullable<Parameters<UiHost['executeAction']>[2]>;
type DefinitionList = PluginActionResultById['workflow.definition.list'];
type SavedDefinition = DefinitionList['definitions'][number];
type RepoDefinition = NonNullable<DefinitionList['repoWorkflows']>[number];
type RunSummaries = PluginActionResultById['workflow.run.summaries'];
type SourceSummary = Extract<RunSummaries, { summaries: unknown }>['summaries'][number];
type AddressedSummary = Extract<RunSummaries, { runSummaries: unknown }>['runSummaries'][number];

export type QaHostApi = Pick<UiHost, 'executeAction'>;

/** One Project and the checkout its files are read from. */
export type QaProject = Readonly<{
    key: string;
    label: string;
    /** The Account's own row for this checkout: the Workflow page finds the folder by it. */
    workspaceId: string;
    /** None of the computers that have it can be reached. */
    offline: boolean;
    /** Missing when the Project has no computer to read its files from. */
    target?: NonNullable<ActionOptions['externalActionTarget']>;
}>;

export type QaPurpose = 'test' | 'suite';
export type QaOutcome = NonNullable<AddressedSummary['outcome']>;
export type QaSuiteResult = Readonly<{ suiteId: string; runId: string; outcome: QaOutcome; at: string; failedStepTitle?: string }>;
export type QaSavedDefinition = SavedDefinition & Readonly<{
    purpose: QaPurpose;
    /** Missing until the summary is available; null means there has been no Run. */
    lastRun?: SourceSummary['lastRun'];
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
    runSummariesError?: unknown;
}>;

export type QaProjectTests = Readonly<{
    definitions: readonly QaRepositoryTest[];
    issues: readonly QaRepositoryIssue[];
    truncated: boolean;
}>;

export type QaRead<T> = Readonly<{ value: T; error?: undefined }> | Readonly<{ error: unknown; value?: undefined }>;

/** Each part arrives on its own, so one slow computer never holds back the rest. A missing part is still being read. */
export type QaOverview = Readonly<{
    projects?: QaRead<readonly QaProject[]>;
    library?: QaRead<QaLibrary>;
    tests: ReadonlyMap<string, QaRead<QaProjectTests>>;
}>;

export const EMPTY_QA_OVERVIEW: QaOverview = Object.freeze({ tests: new Map() });

/** Worst first. */
const OUTCOMES: readonly QaOutcome[] = ['failed', 'not_set_up', 'flaky', 'not_run', 'skipped', 'passed'];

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
    for (const row of page.items) {
        if (!row.listed || row.hidden) continue;
        const current = chosen.get(row.project.projectKey);
        if (!current || rank(row) > rank(current)) chosen.set(row.project.projectKey, row);
    }
    return [...chosen.values()].map(({ project, label, rootPath, machineId, reachable, workspaceAddress }): QaProject => ({
        key: project.projectKey,
        label: projectLabel(label, rootPath),
        workspaceId: workspaceAddress.workspaceId,
        offline: reachable === false,
        ...(machineId ? { target: { kind: 'machine', machineId,
            project: { machineId, directory: rootPath, workspaceRefId: workspaceAddress.workspaceId } } } : {}),
    }));
}

async function readLibrary(hostApi: QaHostApi, signal: AbortSignal): Promise<QaLibrary> {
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

    const { read: results, error: resultsError } = await readResults(hostApi, [...summaries.values()], signal);
    const inSuites = new Map<string, QaSuiteResult[]>();
    for (const { sourceArtifactId: suiteId, lastRun } of summaries.values()) {
        const byTest = new Map<string, QaSuiteResult>();
        for (const { workflowRef, outcome, at, failedStepTitle } of (lastRun && results.get(lastRun.runId)?.memberResults) || []) {
            // One test can run once per row of a table; the worst of them is its result.
            const known = byTest.get(workflowRef);
            if (!known || OUTCOMES.indexOf(outcome) < OUTCOMES.indexOf(known.outcome)) {
                byTest.set(workflowRef, { suiteId, runId: lastRun!.runId, outcome, at, failedStepTitle });
            }
        }
        for (const [test, result] of byTest) inSuites.set(test, [...inSuites.get(test) ?? [], result]);
    }

    const needsYou: QaLibrary['needsYou'][number][] = [];
    const withRuns = definitions.map((found): QaSavedDefinition => {
        const definition = { ...found, inSuites: inSuites.get(found.definitionId) ?? [] };
        const summary = summaries.get(definition.definitionId);
        if (!summary) return definition;
        const { outcome, failedStepTitle } = (summary.lastRun && results.get(summary.lastRun.runId)) || {};
        if (summary.needsYouRunId) {
            needsYou.push({ definitionId: definition.definitionId, runId: summary.needsYouRunId, count: summary.needsYouCount });
        }
        return { ...definition, lastRun: summary.lastRun, outcome, failedStepTitle };
    });
    const runSummariesError = summaryRead.error ?? resultsError;
    return { definitions: withRuns, needsYou, ...(runSummariesError === undefined ? {} : { runSummariesError }) };
}

/** The verdicts of the newest Runs, in one read for all of them. */
async function readResults(hostApi: QaHostApi, summaries: readonly SourceSummary[], signal: AbortSignal) {
    const read = new Map<string, AddressedSummary>();
    const runIds = [...new Set(summaries.flatMap(({ lastRun }) => lastRun ? [lastRun.runId] : []))];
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
    return { definitions, issues, truncated: page.repoWorkflowsTruncated === true };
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
    await Promise.all([
        readSource(() => readLibrary(hostApi, signal)).then(library => settle({ library })),
        (async () => {
            const projects = serverId === undefined ? { value: [] }
                : await readSource(() => readProjects(hostApi, serverId, signal));
            const listed = projects.value ?? [];
            const keys = new Set(listed.map(project => project.key));
            settle({ projects, tests: new Map([...overview.tests].filter(([key]) => keys.has(key))) });
            await Promise.all(listed.map(async project => {
                const tests = await readSource(() => readProjectTests(hostApi, project, signal));
                settle({ tests: new Map(overview.tests).set(project.key, tests) });
            }));
        })(),
    ]);
}
