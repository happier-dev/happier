import { Dimensions } from 'react-native';
import { HAPPIER_COLLECTION_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import {
    WorkflowActionInputSchemasV1,
    WorkflowActionOutputSchemasV1,
    type WorkflowRunPrivateMetadataV1,
    isWorkflowAssignmentRunListV1,
    WorkflowRunListRequestV1Schema,
    type WorkflowRunListRequestV1,
    WorkflowRunListResultV1Schema,
    WorkflowRunCancelRequestV1Schema,
    WorkflowRunCancelResultV1Schema,
    WorkflowRunSummariesRequestV1Schema,
    WorkflowRunSourceSummariesResultV1Schema,
    type WorkflowRunSourceSummariesResultV1,
    WorkflowRunAutomationSummariesRequestV1Schema,
    WorkflowRunAutomationSummariesResultV1Schema,
    type WorkflowRunAutomationSummariesResultV1,
    WorkflowRunCombinedSummariesResultV1Schema,
    type WorkflowRunCombinedSummariesResultV1,
    WorkflowRunAddressedSummariesRequestV1Schema,
    WorkflowRunAddressedSummariesResultV1Schema,
    type WorkflowRunAddressedSummariesResultV1,
    type WorkflowSuiteMemberResultV1,
    RepositoryWorkflowRunSummariesResultV1Schema,
    type RepositoryWorkflowRunSummariesResultV1,
    type WorkflowRunAcceptedContextV1,
    type WorkflowRunGetResultV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import type {
    WorkflowRunStateV1,
    WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import type { RepositoryWorkflowLookupSourceV1 } from '@happier-dev/protocol/workflows/repositoryWorkflowLookupV1';

import { callWorkflowAction } from './callWorkflowAction';
import { WorkflowActionError } from './workflowActionError';
import { createWorkflowRunDetailActions, workflowRunDetailActions } from './workflowRunDetailActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { sync } from '@/sync/sync';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

/**
 * The Workflows collection's Run **list** reader.
 *
 * Exact Run detail, invocation pages and run controls remain owned by the
 * Run-detail reader. Role prefill composes that reader with the starter-scoped list;
 * it does not implement another detail client. Row bodies are stored by the
 * existing Account-scoped `workflowRunsById` owner; this module never keeps
 * a second cache.
 */

export type WorkflowRunListFilter = Readonly<{
    /**
     * Exact-Run selection. The page stays the lean list projection — one Run
     * summary plus its sparse private metadata — with no usage, checkpoint,
     * definition or invocation reads. Background refresh and transcript
     * initial materialization use this; explicit Run detail keeps the full
     * `workflow.run.get` read.
     */
    runId?: string;
    runIds?: readonly string[];
    invocationProvenance?: readonly Readonly<{ runId: string; invocationRecordIds: readonly string[] }>[];
    sourceArtifactId?: string;
    sourceArtifactIds?: readonly string[];
    starter?: WorkflowRunListRequestV1['starter'];
    starterOrigin?: WorkflowRunListRequestV1['starterOrigin'];
    /** `attention: 'required'` asks the server's indexed predicate, not a cached page. */
    attention?: 'required';
    states?: readonly WorkflowRunStateV1[];
    order?: WorkflowRunListRequestV1['order'];
    origin?: 'automation' | 'direct';
    automationId?: string;
    triggerId?: string;
    occurrenceKey?: WorkflowRunListRequestV1['occurrenceKey'];
    occurrences?: ReadonlyArray<Readonly<{ automationId: string; occurrenceKey: NonNullable<WorkflowRunListRequestV1['occurrenceKey']> }>>;
    includeTriggerDispositions?: WorkflowRunListRequestV1['includeTriggerDispositions'];
    originSessionId?: string;
    workSessionId?: string;
    includeActiveWaits?: WorkflowRunListRequestV1['includeActiveWaits'];
    includeAnsweredReviews?: WorkflowRunListRequestV1['includeAnsweredReviews'];
    originDiscussionId?: string;
    targetSessionId?: string;
    underSessionId?: string;
    machineId?: string;
    subject?: WorkflowRunListRequestV1['subject'];
}>;

export type WorkflowRunListPage = Readonly<{
    projection?: 'membership';
    repositoryWorkflowIndexByRunId?: Readonly<Record<string, number>>;
    runs: readonly WorkflowRunSummaryV1[];
    /**
     * Full pages' sparse private metadata: a missing key is a readable Run
     * whose accepted snapshot opened but carries no authored title — the
     * canonical display projector names it Untitled — while an explicit
     * `unavailable` value is content this host could not open. Membership pages
     * never open private content and leave this map empty instead.
     */
    metadataByRunId: Readonly<Record<string, WorkflowRunPrivateMetadataV1 | null>>;
    supportsAnotherRoundByRunId?: Readonly<Record<string, boolean>>;
    callerAccessByRunId?: Readonly<Record<string, WorkflowRunGetResultV1['callerAccess']>>;
    nextCursor: string | undefined;
    invocationProvenance?: ReturnType<typeof WorkflowRunListResultV1Schema.parse>['invocationProvenance'];
    activeWaits?: ReturnType<typeof WorkflowRunListResultV1Schema.parse>['activeWaits'];
    answeredReviews?: ReturnType<typeof WorkflowRunListResultV1Schema.parse>['answeredReviews'];
    answeredReviewsIncomplete?: true;
    triggerDispositions?: readonly NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['triggerDispositions']>[number][];
}>;

/**
 * One window-height of compact collection rows: a presentation preference shared
 * by Workflow Run and Events lists, never a corpus or byte cap.
 */
export function readWorkflowRunListViewportPageLimit(): number {
    return Math.max(1, Math.ceil(Dimensions.get('window').height / HAPPIER_COLLECTION_ROW_METRICS.height.compact));
}

/**
 * One page of Account-scoped Runs. The opaque cursor binds every supplied
 * filter, so a caller must not mix cursors across filters.
 */
export async function listWorkflowRuns(params: Readonly<{
    projection?: 'membership';
    repositoryWorkflows?: readonly RepositoryWorkflowRunSource[];
    filter?: WorkflowRunListFilter;
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> = {}): Promise<WorkflowRunListPage> {
    const accountLifetime = params.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : params.accountLifetime;
    await sync.awaitBootstrapForegroundAcquisition();
    if (accountLifetime?.isCurrent() === false) {
        throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
    }
    throwIfAborted(params.signal);
    const request = WorkflowActionInputSchemasV1['workflow.run.list'].parse({
        ...(params.filter ?? {}),
        ...(params.repositoryWorkflows === undefined ? {} : { repositoryWorkflows: params.repositoryWorkflows }),
        ...(params.projection === undefined ? {} : { projection: params.projection }),
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
    });
    const result = await callWorkflowAction({
        actionId: 'workflow.run.list',
        input: isWorkflowAssignmentRunListV1(request) ? { ...request, includeAssignmentLinks: true } : request,
        parseResult: WorkflowActionOutputSchemasV1['workflow.run.list'].parse,
        fallbackMessage: 'Workflow run list request failed',
        ...(params.signal === undefined ? {} : { signal: params.signal }),
        ...(params.accountLifetime === undefined && accountLifetime === null ? {} : { accountLifetime }),
    });
    const sidecar = result.metadataByRunId;
    const metadataByRunId: Record<string, WorkflowRunPrivateMetadataV1 | null> = result.projection === 'membership' ? {} : Object.fromEntries(
        result.runs.map((run) => [
            run.id,
            // An omitted key is the current host's readable untitled Run.
            sidecar[run.id] ?? null,
        ]),
    );
    return { runs: result.runs, metadataByRunId, nextCursor: result.nextCursor,
        ...(result.projection === 'membership' ? { projection: result.projection } : {}),
        ...(result.repositoryWorkflowIndexByRunId === undefined ? {} : { repositoryWorkflowIndexByRunId: result.repositoryWorkflowIndexByRunId }),
        ...(result.supportsAnotherRoundByRunId ? { supportsAnotherRoundByRunId: result.supportsAnotherRoundByRunId } : {}),
        ...(result.callerAccessByRunId ? { callerAccessByRunId: result.callerAccessByRunId } : {}),
        ...(result.invocationProvenance ? { invocationProvenance: result.invocationProvenance } : {}),
        ...(result.activeWaits === undefined ? {} : { activeWaits: result.activeWaits }),
        ...(result.answeredReviews === undefined ? {} : { answeredReviews: result.answeredReviews }),
        ...(result.answeredReviewsIncomplete ? { answeredReviewsIncomplete: true as const } : {}),
        ...(result.triggerDispositions === undefined ? {} : { triggerDispositions: result.triggerDispositions }) };
}

/** Complete membership for a demanded relation, following the server's response-byte continuations. */
export async function listAllWorkflowRuns(params: Readonly<{
    projection?: 'membership';
    filter: WorkflowRunListFilter;
    signal: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<Pick<WorkflowRunListPage, 'runs' | 'metadataByRunId' | 'supportsAnotherRoundByRunId' | 'callerAccessByRunId'>> {
    const runs: WorkflowRunSummaryV1[] = [];
    const metadataByRunId: Record<string, WorkflowRunPrivateMetadataV1 | null> = {};
    const supportsAnotherRoundByRunId: Record<string, boolean> = {};
    const callerAccessByRunId: Record<string, WorkflowRunGetResultV1['callerAccess']> = {};
    let cursor: string | undefined;
    do {
        throwIfAborted(params.signal);
        const page = await listWorkflowRuns({ ...params, ...(cursor === undefined ? {} : { cursor }) });
        throwIfAborted(params.signal);
        runs.push(...page.runs);
        Object.assign(metadataByRunId, page.metadataByRunId);
        Object.assign(supportsAnotherRoundByRunId, page.supportsAnotherRoundByRunId);
        Object.assign(callerAccessByRunId, page.callerAccessByRunId);
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    return { runs, metadataByRunId, supportsAnotherRoundByRunId, callerAccessByRunId };
}

export type WorkflowMachineControlRun = NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['machineRuns']>[number];

/**
 * Other people's active Runs placed on a Machine this Account owns: one page of
 * four content-free facts. The server decides ownership; anyone else reads an empty page.
 */
export async function listMachineControlWorkflowRuns(params: Readonly<{
    machineId: string;
    cursor?: string;
    signal?: AbortSignal;
    accountLifetime: ServerAccountScopeLifetime | null;
}>): Promise<Readonly<{ runs: readonly WorkflowMachineControlRun[]; nextCursor: string | undefined }>> {
    const result = await callWorkflowAction({
        actionId: 'workflow.run.list',
        input: WorkflowRunListRequestV1Schema.parse({ projection: 'machine_control', machineId: params.machineId,
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }) }),
        parseResult: (value) => WorkflowRunListResultV1Schema.parse(value),
        fallbackMessage: 'Workflow run list request failed',
        accountLifetime: params.accountLifetime,
        ...(params.signal === undefined ? {} : { signal: params.signal }),
    });
    return { runs: result.machineRuns ?? [], nextCursor: result.nextCursor };
}

/** Stop as the owner of the exact Machine the Run is placed on. The receipt carries only its intent. */
export async function stopWorkflowRunAsMachineOwner(params: Readonly<{
    runId: string;
    machineId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
}>) {
    return await callWorkflowAction({
        actionId: 'workflow.run.cancel',
        input: WorkflowRunCancelRequestV1Schema.parse({ runId: params.runId, expectedRevision: 0, machineId: params.machineId }),
        parseResult: (value) => WorkflowRunCancelResultV1Schema.parse(value),
        fallbackMessage: 'Workflow run stop request failed',
        accountLifetime: params.accountLifetime,
    });
}

/** FIN §4.8: memory is the starter's newest accepted Run, not another preference store. */
export async function readWorkflowRunRolePrefill(params: Readonly<{
    sourceArtifactId: string;
    signal: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowRunAcceptedContextV1['roleOverrides']> {
    const detail = params.accountLifetime === undefined ? workflowRunDetailActions
        : createWorkflowRunDetailActions({ accountLifetime: params.accountLifetime });
    const page = await listWorkflowRuns({ projection: 'membership', filter: { sourceArtifactId: params.sourceArtifactId, starter: 'current_account' },
        limit: 1, signal: params.signal,
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }) });
    const latest = page.runs[0];
    if (!latest) return undefined;
    const accepted = await detail.getRun(latest.id, params.signal, { includeUsage: false });
    return accepted.acceptedContext.roleOverrides;
}

async function executeWorkflowSummariesAction<T>(
    input: unknown,
    parseResult: (value: unknown) => T,
    options: Readonly<{ signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null }>,
): Promise<T> {
    return await callWorkflowAction({
        actionId: 'workflow.run.summaries',
        input,
        parseResult,
        fallbackMessage: 'Workflow run summaries request failed',
        ...(options.accountLifetime === undefined ? {} : { accountLifetime: options.accountLifetime }),
        ...(options.signal ? { signal: options.signal } : {}),
    });
}

/** Lean batch for the rendered saved-workflow page; no Run-detail cache or reads. */
export async function summarizeWorkflowRuns(params: Readonly<{
    sourceArtifactIds: readonly string[]; recent: number; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowRunSourceSummariesResultV1> {
    return await executeWorkflowSummariesAction(
        WorkflowRunSummariesRequestV1Schema.parse({ sourceArtifactIds: params.sourceArtifactIds, recent: params.recent }),
        value => WorkflowRunSourceSummariesResultV1Schema.parse(value),
        params,
    );
}

/** Public latest-status facts for demanded Automations; never acquires private Run content. */
export async function summarizeWorkflowAutomationRuns(params: Readonly<{
    automationIds: readonly string[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowRunAutomationSummariesResultV1> {
    return await executeWorkflowSummariesAction(
        WorkflowRunAutomationSummariesRequestV1Schema.parse({ automationIds: params.automationIds }),
        value => WorkflowRunAutomationSummariesResultV1Schema.parse(value),
        params,
    );
}

/** Combined library + Automation summaries in one request when both are pending. */
export async function summarizeWorkflowCombinedRuns(params: Readonly<{
    sourceArtifactIds: readonly string[]; recent: number; automationIds: readonly string[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowRunCombinedSummariesResultV1> {
    return await executeWorkflowSummariesAction(
        WorkflowRunSummariesRequestV1Schema.parse({
            sourceArtifactIds: params.sourceArtifactIds, recent: params.recent, automationIds: params.automationIds,
        }),
        value => WorkflowRunCombinedSummariesResultV1Schema.parse(value),
        params,
    );
}

/** A Workflow file as its Runs remember it: its Project (`projectWorkspaceRefV1(ref).projectKey`), branch (null when detached) and reference. */
export type RepositoryWorkflowRunSource = RepositoryWorkflowLookupSourceV1;
export type RepositoryWorkflowRunSummary = Readonly<{
    source: RepositoryWorkflowRunSource;
    /** The newest settled Run; null when none is recorded for this file on this branch. */
    lastRun: RepositoryWorkflowRunSummariesResultV1['repositoryWorkflowSummaries'][number]['lastRun'];
}>;

/** The newest settled Run of each repository Workflow, in one read. An encrypted Account's lookup keys are made on the device, by the Action itself. */
export async function summarizeRepositoryWorkflowRuns(params: Readonly<{
    sources: readonly RepositoryWorkflowRunSource[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<readonly RepositoryWorkflowRunSummary[]> {
    const { repositoryWorkflowSummaries } = await executeWorkflowSummariesAction(
        { repositoryWorkflows: params.sources }, value => RepositoryWorkflowRunSummariesResultV1Schema.parse(value), params);
    return repositoryWorkflowSummaries.map(({ lastRun, ...source }) => ({ source, lastRun }));
}

/** How a test's or a suite's Run ended, and where it stopped when that is known. A Run of an ordinary Workflow has only its id. */
export type WorkflowTestRunSummary = Omit<WorkflowRunAddressedSummariesResultV1['runSummaries'][number], 'memberResults'>;
export async function summarizeWorkflowTestRuns(params: Readonly<{
    runIds: readonly string[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<readonly WorkflowTestRunSummary[]> {
    return (await readWorkflowAddressedSummaries(params)).map(({ memberResults: _members, ...summary }) => summary);
}

/** Open only the addressed verdicts, including suite members, through the Run summary owner. */
export async function readWorkflowAddressedSummaries(params: Readonly<{
    runIds: readonly string[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowRunAddressedSummariesResultV1['runSummaries']> {
    const summaries: WorkflowRunAddressedSummariesResultV1['runSummaries'] = [];
    let cursor: string | undefined;
    do {
        const page: WorkflowRunAddressedSummariesResultV1 = await executeWorkflowSummariesAction(
            WorkflowRunAddressedSummariesRequestV1Schema.parse({ runIds: params.runIds, ...(cursor === undefined ? {} : { cursor }) }),
            value => WorkflowRunAddressedSummariesResultV1Schema.parse(value),
            params,
        );
        summaries.push(...page.runSummaries);
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    return summaries;
}

/** What became of each test of one suite's Run, from the owner that decides it. */
export async function readWorkflowSuiteMemberResults(params: Readonly<{
    runId: string; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<readonly WorkflowSuiteMemberResultV1[]> {
    return (await readWorkflowSuiteRunsMemberResults({ ...params, runIds: [params.runId] })).get(params.runId) ?? [];
}

/** The same outcomes for several Runs of suites, in one request while they fit one answer. */
export async function readWorkflowSuiteRunsMemberResults(params: Readonly<{
    runIds: readonly string[]; signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<ReadonlyMap<string, readonly WorkflowSuiteMemberResultV1[]>> {
    return new Map((await readWorkflowAddressedSummaries(params)).map(summary => [summary.runId, summary.memberResults ?? []]));
}

/** Shared read windows; starter membership belongs to SessionListFilterV1. */
export const WORKFLOW_RUN_LIST_FILTERS = ['all', 'active', 'attention', 'experiments'] as const;
export type WorkflowRunListFilterId = (typeof WORKFLOW_RUN_LIST_FILTERS)[number] | 'answered-reviews' | 'queued-automation' | `automation:${string}` | `trigger:${string}` | `assignment:${string}` | `source:${string}` | `destination:${string}` | `machine:${string}` | `machine-history:${string}` | `under:${string}` | `exact:${string}` | `session-origin:${string}` | `session-destination:${string}` | `session-work:${string}` | `discussion-origin:${string}` | `subject:${string}`;

export function workflowAssignmentRunWindowId(workflowId: string, triggerId: string): `assignment:${string}` {
    return `assignment:${JSON.stringify([workflowId, triggerId])}`;
}

export function isWorkflowAssignmentRunWindowId(id: string): id is `assignment:${string}` {
    return id.startsWith('assignment:');
}

export function workflowRunSubjectWindowId(subject: NonNullable<WorkflowRunListFilter['subject']>): `subject:${string}` {
    return `subject:${JSON.stringify(subject)}`;
}

export function filterValidWorkflowRunIds(runIds: readonly string[]): string[] {
    return [...new Set(runIds.filter(id => WorkflowRunIdV1Schema.safeParse(id).success))].sort();
}

export function exactWorkflowRunWindowId(runIds: readonly string[]): `exact:${string}` {
    return `exact:${JSON.stringify(filterValidWorkflowRunIds(runIds))}`;
}

/**
 * Projects a filter chip onto the canonical request.
 *
 * **Needs you** asks the server for `attention: 'required'` so an off-page
 * approval is discoverable before this client has loaded any invocation.
 * Boundary-paused alone is deliberately not attention.
 */
export function buildWorkflowRunListFilter(id: WorkflowRunListFilterId): WorkflowRunListFilter {
    if (id === 'answered-reviews') return { includeAnsweredReviews: true };
    if (id.startsWith('subject:')) return {
        subject: WorkflowRunListRequestV1Schema.shape.subject.parse(JSON.parse(id.slice('subject:'.length))), includeActiveWaits: true,
    };
    if (id.startsWith('discussion-origin:')) return { originDiscussionId: id.slice('discussion-origin:'.length), includeActiveWaits: true };
    if (id.startsWith('session-origin:')) return { originSessionId: id.slice('session-origin:'.length), includeActiveWaits: true };
    if (id.startsWith('session-work:')) return { workSessionId: id.slice('session-work:'.length), includeActiveWaits: true };
    if (id.startsWith('session-destination:')) return { targetSessionId: id.slice('session-destination:'.length) };
    if (id.startsWith('exact:')) return { runIds: WorkflowRunListRequestV1Schema.shape.runIds.parse(JSON.parse(id.slice('exact:'.length))) };
    if (id.startsWith('automation:')) return { automationId: id.slice('automation:'.length) };
    if (id.startsWith('source:')) return { sourceArtifactId: id.slice('source:'.length) };
    if (isWorkflowAssignmentRunWindowId(id)) {
        const [sourceArtifactId, triggerId]: [string, string] = JSON.parse(id.slice('assignment:'.length));
        return { sourceArtifactId, triggerId, origin: 'automation' };
    }
    if (id.startsWith('trigger:')) return { triggerId: id.slice('trigger:'.length) };
    if (id.startsWith('destination:')) return { targetSessionId: id.slice('destination:'.length), ...buildWorkflowRunListFilter('active') };
    if (id.startsWith('machine-history:')) return { machineId: id.slice('machine-history:'.length) };
    // The caller's own Runs only: what other people run on a Machine is its manager's separate read.
    if (id.startsWith('machine:')) return { machineId: id.slice('machine:'.length), starter: 'current_account', ...buildWorkflowRunListFilter('active') };
    if (id.startsWith('under:')) return { underSessionId: id.slice('under:'.length) };
    switch (id) {
        case 'all':
            return {};
        case 'active':
            return { states: ['queued', 'claimed', 'running', 'pause_requested', 'paused', 'interrupted'] };
        case 'attention':
            return { attention: 'required' };
        case 'experiments':
            return { starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN };
        // The caller's own dates and starts nothing has taken yet: Home and a Bot's page find the waiting ones in it.
        case 'queued-automation':
            return { origin: 'automation', states: ['queued'], starter: 'current_account' };
    }
    throw new Error('Unknown workflow Run window');
}
