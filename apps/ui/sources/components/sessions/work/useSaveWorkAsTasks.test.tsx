import * as React from 'react';
import { Pressable } from 'react-native';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    InternalTaskPlanCreateAppliedSchema,
    type InternalTaskSnapshotSchema,
    InternalTaskPlanCreateInputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';

import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { changeTodoAskV1, TodoIndexV1StoredSchema, TodoItemV1Schema } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { act, createDeferred, findAllHostTestInstances, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { subscribeBoardTaskItems, type BoardTaskItems } from '@/components/boards/model/boardTaskItems';
import { createPluginUiClientExecutableRegistrationIndex } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createExternalWorkItemsPluginFixture, createWorkItemsAccountFixture } from '@/dev/testkit/fixtures/workItemsPlugin';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import {
    ServerCredentialAccountScopeBindingProvider,
    useServerCredentialAccountScopeBinding,
    useServerCredentialAccountScopes,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { describePieceGroup } from '@/components/work/status/workStatusBuckets';

import { projectSessionWorkTaskPieces, type PresentedSessionTaskItems } from './sessionWorkTaskItems';
import { useSaveWorkAsTasks } from './useSaveWorkAsTasks';
import { projectWork, type WorkProjection, type WorkProjectionInput } from './workProjection';
import { WorkTasksPressProvider } from './workTasksPress';

const { write, read, list, getRun, history } = vi.hoisted(() => ({
    write: vi.fn(), read: vi.fn(), list: vi.fn(), getRun: vi.fn(), history: vi.fn(),
}));

// The Task Action endpoint is the boundary. Keep the front door, mounted
// Account admission, Work projection, save hook and rendered line real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...original,
        createFrontDoorActionExecute: (executor, options) => original.createFrontDoorActionExecute(executor ?? {
            execute: (id, input, context) => {
                if (id === INTERNAL_TASK_LIST_ACTION_ID_V1) return list(input, context?.expectedAccountId, context?.serverId);
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return getRun(input);
                if (id === 'workflow.run.invocations.list') return history(input);
                if (id !== 'tasks.internal.read') throw new Error(`Unexpected Action read: ${id}`);
                return read(input, context?.expectedAccountId);
            },
            executeConfirmed: (id, input, context) => {
                if (id !== 'tasks.internal.create') throw new Error(`Unexpected Action write: ${id}`);
                return write(input, context?.expectedAccountId);
            },
        }, options),
    } satisfies typeof original;
});

installDisconnectedServerSocketBoundary();
beforeEach(() => {
    write.mockReset();
    read.mockReset();
    list.mockReset();
    getRun.mockReset();
    history.mockReset();
});
afterEach(standardCleanup);

const SAVE = 'session-work-more.work.saveAsTasks';
const LINE = 'work-tasks-saved';
const CLOSE = 'work-tasks-saved-close';
const CHECK = 'work-tasks-save-check';
const AGAIN = 'work-tasks-save-again';
const SESSION_TITLE = 'Ship the build';
const resolving = { binding: null, resolution: { kind: 'resolving' } } as const;

type Session = ReturnType<typeof createSessionFixture>;
type Report = WorkProjectionInput['reportSessions'][number];

function report(sessionId: string, title: string, state: 'in_progress' | 'completed' | 'failed', createdAt: number, managerSessionId = 'lead'): Report {
    const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
        active: true, activeAt: 100, latestTurnStatus: state, latestTurnStatusObservedAt: 100,
    }), 100);
    return {
        sessionId, managerSessionId, title, createdAt, agentId: null, facts: [], archived: false, stalled: false,
        statusFacts: state === 'failed' ? { ...statusFacts, latestWorkerUpdate: { ownerState: 'failed', createdAt: 100 } } : statusFacts,
    };
}

function work(sessionId: string, overrides: Partial<WorkProjectionInput> = {}): WorkProjection {
    return projectWork({
        sessionId, reportSessions: [report('build', 'Build', 'in_progress', 1, sessionId)],
        agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
        ...overrides,
    });
}

function WorkPane({ session, projection, waitingForSaveBinding, taskItems, own = true, readSubagentForEntry }: Readonly<{
    session: Session;
    projection: WorkProjection;
    waitingForSaveBinding?: boolean;
    taskItems?: PresentedSessionTaskItems;
    own?: boolean;
    readSubagentForEntry?: (entryId: string) => SessionSubagent | null;
}>) {
    const { id: sessionId, serverId } = session;
    const liveAgentActivity = useSessionAgentActivity({ sessionId, serverId, session });
    const agentActivity = readSubagentForEntry === undefined ? liveAgentActivity
        : { ...liveAgentActivity, readSubagentForEntry };
    const credential = useServerCredentialAccountScopeBinding(serverId);
    const bindings = useServerCredentialAccountScopes([serverId]);
    const operationBinding = serverId ? bindings.get(serverId) : undefined;
    const { action, line } = useSaveWorkAsTasks({
        sessionId, serverId: serverId ?? null, own, sources: { projection, agentActivity, operationBinding, taskItems }, place: 'pane',
    });
    return <>
        {action ? <Pressable testID={action.inlineTestID} accessibilityLabel={action.title} accessibilityHint={action.subtitle ?? undefined} onPress={action.onPress} /> : null}
        <ServerCredentialAccountScopeBindingProvider serverId={serverId ?? null} state={waitingForSaveBinding ? resolving : credential}>
            {line}
        </ServerCredentialAccountScopeBindingProvider>
    </>;
}

async function setup() {
    const home = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://work-task-save.test', accountId: 'owner', currentAccount: true }],
        route: () => undefined,
    });
    onTestFinished(home.dispose);
    const serverId = home.homes.home!.id;
    const session = (id: string) => createSessionFixture({
        id, serverId, ownerAccountId: 'owner', metadata: { name: SESSION_TITLE, path: '/repo', host: 'dev', flavor: 'claude' },
    });
    const lead = session('lead');
    const next = session('next');
    storage.getState().applySessions([lead, next]);
    const success = (raw: unknown, accountId = 'owner'): ActionExecuteResult => {
        const { plan } = InternalTaskPlanCreateInputSchema.parse(raw);
        const tasks = plan.tasks.filter(task => task.representedBy === undefined);
        return {
            ok: true,
            result: InternalTaskPlanCreateAppliedSchema.parse({
                status: 'plan_applied', scope: { serverId, accountId },
                // One piece is a Task of its own: no job stands above it.
                ...(tasks.length > 1 ? { jobTaskId: 'job' } : {}),
                tasks: tasks.map(task => ({ planTaskId: task.id, taskId: `saved-${task.id}` })),
            }),
        };
    };
    const listed = (todos: readonly TaskSnapshot[] = [], accountId = 'owner', resolvedHome = serverId): ActionExecuteResult => ({
        ok: true, result: { status: 'ok', scope: { serverId: resolvedHome, accountId }, todos, undoneOrder: [], completedOrder: [] },
    });
    list.mockImplementation((_input, accountId, resolvedHome) => listed([], accountId, resolvedHome));
    write.mockImplementation(success);
    const mount = async (initialProjection = work(lead.id), waitingForSaveBinding = false, taskItems?: PresentedSessionTaskItems, readSubagentForEntry?: (entryId: string) => SessionSubagent | null) => {
        const screen = await renderScreen(<WorkPane session={lead} projection={initialProjection} waitingForSaveBinding={waitingForSaveBinding} taskItems={taskItems} readSubagentForEntry={readSubagentForEntry} />,
            { wrapper: WorkTasksPressProvider });
        await vi.waitFor(() => expect(screen.findHostByTestId(SAVE)).toBeTruthy());
        return Object.assign(screen, {
            show: (projection: WorkProjection, { session = lead, own = true }: { session?: Session; own?: boolean } = {}) =>
                screen.update(<WorkPane session={session} projection={projection} own={own} taskItems={taskItems} />),
            lineText: () => {
                const line = screen.findHostByTestId(LINE);
                return line ? findAllHostTestInstances(line, () => true)
                    .flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ') : '';
            },
            save: () => screen.pressByTestIdAsync(SAVE),
        });
    };
    return { home, lead, next, mount, success, listed };
}

function savedText(counts: { count: number; needsYou: number; review: number; working: number; open: number; waiting?: number }, job = counts.count > 1) {
    return t('session.planOutput.workSaved', { ...counts, job,
        waitingPart: counts.waiting ? `${counts.waiting} ${describePieceGroup('waiting')}` : undefined });
}

it('writes all Work parts as they stand and shows the counts, including the waiting helper', async () => {
    const { mount, lead } = await setup();
    storage.getState().applyMessages(lead.id, [{
        id: 'notes-report', seq: 1, createdAt: 100, localId: null, role: 'event', isSidechain: false,
        content: { type: 'worker-update', update: { v: 1, workerKind: 'session', workerId: 'notes',
            ownerState: 'settled', wake: 'finished', canInspect: true, headline: 'Draft ready', result: 'Wrote the release notes.' } },
    }]);
    const screen = await mount(work('lead', {
        reportSessions: [report('build', 'Build', 'in_progress', 1), report('notes', 'Write notes', 'completed', 3),
            report('retry', 'Re-run the checks', 'failed', 4)],
        agentEntries: [{
            id: 'question', kind: 'subagent', status: 'waiting', title: 'Ask about the deploy',
            startedAtMs: 2, endedAtMs: null, runId: null, metaDetail: null, parentId: null,
            subagentId: null, sidechainId: null, detailState: 'unloaded', provenance: 'headline', attentionKinds: [],
        }],
    }));
    expect(write).not.toHaveBeenCalled();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 4, needsYou: 1, review: 1, working: 1, open: 0, waiting: 1 })));
    expect(screen.lineText()).toContain('Claude');
    expect(write.mock.calls).toEqual([[{
        plan: {
            sessionId: 'lead', source: { kind: 'session_work', id: 'session:build' }, title: SESSION_TITLE,
            tasks: [
                { id: 'session:build', title: 'Build', work: { state: 'working', attempt: { sessionId: 'build' } } },
                { id: 'agent:question', title: 'Ask about the deploy', work: { state: 'working', attempt: { sessionId: 'lead' } } },
                { id: 'session:notes', title: 'Write notes', work: { state: 'returned', attempt: { sessionId: 'notes' }, report: 'Wrote the release notes.' } },
                { id: 'session:retry', title: 'Re-run the checks', endedAttempt: { sessionId: 'retry' } },
            ],
        },
    }, 'owner']]);
});

it('says what a job offers in the menu only when several helpers would become Tasks', async () => {
    const { mount } = await setup();
    const words = (job: boolean) => t('session.planOutput.workGoesOn', { job });
    expect(words(true)).not.toBe(words(false));
    const screen = await mount();
    const hint = () => screen.findHostByTestId(SAVE)?.props.accessibilityHint;
    expect(hint()).toBe(words(false));
    await screen.show(work('lead', { reportSessions: [report('build', 'Build', 'in_progress', 1), report('deploy', 'Deploy', 'in_progress', 2)] }));
    expect(hint()).toBe(words(true));
});

function mountWorkflowWork(options: {
    repeat?: boolean; otherWork?: boolean; startedBy?: 'agent' | 'user'; originSessionId?: string; fourthStep?: boolean; stepSession?: boolean;
    withoutStepCount?: boolean; skipped?: number; stopped?: boolean; extraSteps?: number;
} = {}) {
    const startedBy = options.startedBy ?? 'agent';
    const origin = { kind: 'direct' as const, originSessionId: options.originSessionId ?? 'lead' };
    const run = createWorkflowRunSummaryFixture({
        ownerAccountId: 'owner', origin, startedBy,
        ...(options.withoutStepCount ? {} : { stepProgress: { completed: 1, total: 3 + Number(options.fourthStep === true) + (options.extraSteps ?? 0), skipped: options.skipped } }),
    });
    const step = (id: string, name: string) => ({
        kind: 'step', id, name, document: { text: name, references: [], attachments: [] },
        input: [], result: { kind: 'text' },
    } satisfies WorkflowDefinitionV1['blocks'][number]);
    const definition = createWorkflowDefinitionFixture({ blocks: [
        step('step-0', 'Read the brief'), step('step-1', 'Draft the change'),
        options.repeat ? {
            kind: 'loop', id: 'step-2', name: 'Refine until ready',
            repetition: {
                kind: 'evaluate', maxIterations: 3, history: 'latest',
                evaluator: { ...step('judge', 'Decide whether to continue'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
            },
            body: [step('revise', 'Revise the draft')],
        } : step('step-2', 'Verify the draft'),
        ...(options.fourthStep ? [step('step-3', 'Send the draft')] : []),
        ...Array.from({ length: options.extraSteps ?? 0 }, (_, offset) => step(`step-${offset + 3 + Number(options.fourthStep === true)}`, `Step ${offset + 4 + Number(options.fourthStep === true)}`)),
    ] });
    getRun.mockReturnValue({ ok: true, result: WorkflowRunGetResultV1Schema.parse({
        run: options.stopped ? { ...run, state: 'cancelled', revision: 2 } : run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
        acceptedContext: {
            startedBy, source: { kind: 'inline' }, inputs: {},
            machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin,
        },
    }) });
    const invocation = (position: number, lifecycle: 'running' | 'completed' | 'cancelled' | 'skipped', parentRevision: number) => {
        const root = position < 0;
        const index = createWorkflowInvocationIndexFixture({
            id: root ? 'root' : `invocation-${position}`, runId: run.id, parentRecordId: root ? null : 'root',
            memberOrdinal: String(root ? 0 : position), sequence: String(position + 1), lifecycle,
        });
        return WorkflowInvocationDetailV1Schema.parse({
            index, parentRevision,
            progress: {
                kind: 'happier.workflow-progress.v1', invocationPath: { blockId: root ? '$root' : `step-${position}`, scope: [] },
                blockKind: root ? 'root' : 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
                ...(root || lifecycle === 'skipped' ? {} : { execution: { kind: 'session_ready', sessionId: `worker-${position}` } }),
                ...(lifecycle === 'completed' ? { result: 'The brief is ready.' } : {}),
            },
        });
    };
    const setHistory = (lastStep?: 'running' | 'completed' | 'skipped') => {
        const parentRevision = options.stopped || lastStep !== undefined ? 2 : 1;
        const lifecycle = options.stopped ? 'cancelled' : 'running';
        const invocationDetails = [invocation(-1, lifecycle, parentRevision), invocation(0, 'completed', parentRevision),
            invocation(1, lifecycle, parentRevision), ...(lastStep ? [invocation(2, lastStep, parentRevision)] : [])];
        history.mockReturnValue({ ok: true, result: { invocations: invocationDetails.map(({ index }) => index), invocationDetails, parentRevision } });
    };
    setHistory();
    return { setHistory, run, projection: work('lead', {
        reportSessions: [
            ...(options.otherWork ? [report('helper', 'Check the release', 'in_progress', 1)] : []),
            ...(options.stepSession ? [{
                ...report('worker-0', '1 · Read the brief', 'in_progress', 1),
                origin: { kind: 'run_step' as const, runId: run.id },
            }] : []),
        ],
        managedRuns: [{ run, title: 'Release', word: 'Running' }],
    }) };
}

it.each(['agent', 'user'] as const)('saves the same four workflow Tasks once when started by %s', async startedBy => {
    const { mount, home } = await setup();
    const { projection, setHistory, run } = mountWorkflowWork({ startedBy, fourthStep: true, stepSession: true });
    expect(projection.workflows[0]).toMatchObject({ open: { kind: 'workflow_run', runId: run.id }, workflowStepProgress: { completed: 1, total: 4 } });
    expect(projection.workflows[0]?.timelineStarterKey).toBe(startedBy === 'agent' ? 'session:lead' : undefined);
    expect(projection.sessions[0]?.workflowStepRunId).toBe(run.id);
    const rows = new Map<string, { key: string; value: unknown; version: number }>();
    const port: AccountJsonKvCollectionPort = {
        read: async key => rows.get(key) ?? { value: null, version: -1 },
        list: async () => Array.from(rows.values()),
        mutate: async mutations => {
            const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
            for (const row of results) rows.set(row.key, row);
            return { success: true, results };
        },
    };
    const scope = { serverId: home.homes.home!.id, accountId: 'owner' };
    const execute = async (actionId: 'tasks.internal.create' | 'tasks.internal.read', input: unknown) =>
        executeInternalTaskAction({
            actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused',
            acceptanceAuthor: { kind: 'person', accountId: scope.accountId },
        });
    const replies: ReturnType<typeof InternalTaskPlanCreateAppliedSchema.parse>[] = [];
    write.mockImplementation(async input => {
        const result = InternalTaskPlanCreateAppliedSchema.parse(await execute('tasks.internal.create', input));
        replies.push(result);
        if (replies.length === 1) throw new TypeError('Connection lost after saving');
        return { ok: true, result };
    });
    read.mockImplementation(async input => ({ ok: true, result: await execute('tasks.internal.read', input) }));
    const screen = await mount(projection);
    expect(history).not.toHaveBeenCalled();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveUnsure')));
    const first = replies[0]!;
    expect(first.jobTaskId).toBeTruthy();
    expect(first.tasks).toHaveLength(4);
    const tasks = first.tasks.map(({ taskId }) => TodoItemV1Schema.parse(rows.get(`todo.${taskId}`)?.value));
    expect(tasks).toMatchObject([
        { title: 'Read the brief', state: 'ready_for_review', settledClaim: { attempt: { sessionId: 'worker-0' } }, report: 'The brief is ready.' },
        { title: 'Draft the change', state: 'started', attemptBinding: { sessionId: 'worker-1' }, blockedBy: [tasks[0]!.id] },
        { title: 'Verify the draft', state: 'started', attemptBinding: { sessionId: 'lead', runId: run.id }, blockedBy: [tasks[1]!.id] },
        { title: 'Send the draft', state: 'started', attemptBinding: { sessionId: 'lead', runId: run.id }, blockedBy: [tasks[2]!.id] },
    ]);
    const upcomingKey = `todo.${tasks[2]!.id}`;

    setHistory('completed');
    await screen.pressByTestIdAsync(CHECK);
    await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
    expect(history).toHaveBeenCalledTimes(1);
    expect(read.mock.calls).toEqual([write.mock.calls[0]]);
    await screen.pressByTestIdAsync(CLOSE);
    await screen.save();
    await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
    expect(replies[1]).toMatchObject({ jobTaskId: first.jobTaskId, tasks: first.tasks });
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[1]?.[0]).plan.tasks[2]).toMatchObject({
        work: { state: 'returned', attempt: { sessionId: 'worker-2' }, report: 'The brief is ready.' },
    });
    expect(TodoItemV1Schema.parse(rows.get(upcomingKey)?.value)).toMatchObject({
        state: 'ready_for_review', settledClaim: { attempt: { sessionId: 'worker-2' } }, report: 'The brief is ready.',
    });
    expect(getRun).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(2);
});

it.each([
    { title: 'several eligible steps', options: {}, job: true },
    { title: 'one eligible step', options: { skipped: 2 }, job: false },
    { title: 'an unknown step count', options: { withoutStepCount: true }, job: false },
])('describes the save from Work alone when one Workflow has $title', async ({ options, job }) => {
    const { mount } = await setup();
    const { projection } = mountWorkflowWork(options);
    const screen = await mount(projection);
    expect(screen.findHostByTestId(SAVE)?.props.accessibilityHint).toBe(t('session.planOutput.workGoesOn', { job }));
    expect(getRun).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
});

it('does not save a foreign Workflow or its step Session even when both are shown in Work', async () => {
    const { mount } = await setup();
    const { projection, run } = mountWorkflowWork({ originSessionId: 'elsewhere', stepSession: true, otherWork: true });
    expect(projection.workflows[0]?.open).toEqual({ kind: 'workflow_run', runId: run.id });
    expect(projection.sessions.find(item => item.key === 'session:worker-0')?.workflowStepRunId).toBe(run.id);
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks.map(({ id }) => id))
        .toEqual(['session:helper']);
    expect(getRun).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
});

it('starts an upcoming saved Task only once while its Workflow is still running', async () => {
    const { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } =
        await import('../../../../../cli/src/daemon/workflows/workflowCoordinator.testkit');
    const { mount, home, next } = await setup();
    const run = createWorkflowRunSummaryFixture({
        id: 'release-run', ownerAccountId: 'owner', origin: { kind: 'direct', originSessionId: 'lead' }, startedBy: 'agent',
    });
    const definition = createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        blocks: [['draft', 'Draft the change'], ['verify', 'Verify the draft']].map(([id, name]) => ({
            kind: 'step', id: id!, name: name!, document: { text: name!, references: [], attachments: [] },
            input: [], result: { kind: 'text' },
        })),
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const firstStarted = createDeferred<void>();
    const finishFirst = createDeferred<void>();
    const starts: string[] = [];
    const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async ({ step, beforeInputAdmission, onInputAccepted }) => {
            await beforeInputAdmission(step.name);
            await onInputAccepted({ kind: 'session', sessionId: 'workflow-draft', localInputId: step.id });
            starts.push(`workflow:${step.id}`);
            if (step.id === 'draft') {
                firstStarted.resolve();
                await finishFirst.promise;
            }
            return { kind: 'completed', result: 'Done' };
        },
    });
    getRun.mockReturnValue({ ok: true, result: WorkflowRunGetResultV1Schema.parse({
        run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
        acceptedContext: {
            startedBy: 'agent', source: { kind: 'inline' }, inputs: {},
            machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: run.origin,
        },
    }) });
    history.mockImplementation(async () => {
        const rows = await Promise.all(store.list().map(row => store.readInvocationBindingRow(row.recordId)));
        const parentRevision = 1;
        const root = rows.find(row => row?.index.parentRecordId)?.index.parentRecordId;
        if (root && !rows.some(row => row?.index.id === root)) rows.unshift(await store.readInvocationBindingRow(root));
        const invocationDetails = rows.flatMap(row => row ? [WorkflowInvocationDetailV1Schema.parse({ ...row, parentRevision })] : []);
        return { ok: true, result: { invocations: invocationDetails.map(({ index }) => index), invocationDetails, parentRevision } };
    });

    const rows = new Map<string, { key: string; value: unknown; version: number }>();
    const port: AccountJsonKvCollectionPort = {
        read: async key => rows.get(key) ?? { value: null, version: -1 },
        list: async () => [...rows.values()],
        mutate: async mutations => {
            const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
            for (const row of results) rows.set(row.key, row);
            return { success: true, results };
        },
    };
    const scope = { serverId: home.homes.home!.id, accountId: 'owner' };
    const execute = (actionId: 'tasks.internal.create' | 'tasks.internal.transition', input: unknown) =>
        executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused',
            acceptanceAuthor: { kind: 'person', accountId: scope.accountId } });
    write.mockImplementation(async input => ({ ok: true, result: InternalTaskPlanCreateAppliedSchema.parse(
        await execute('tasks.internal.create', input),
    ) }));
    const running = coordinator.run({ runId: run.id, definition, inputs: {}, originSessionId: 'lead',
        executionTarget: { kind: 'session' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    let outcome;
    try {
        await Promise.race([firstStarted.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
        const screen = await mount(work('lead', {
            managedRuns: [{ run, title: 'Release', word: 'Running' }],
            reportSessions: [report(next.id, 'Unrelated work', 'in_progress', 1, 'other-lead')],
        }));
        await screen.save();
        await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
        const tasks = [...rows.values()].flatMap(({ value, version }) => {
            const parsed = TodoItemV1Schema.safeParse(value);
            return parsed.success && !parsed.data.group ? [{ ...parsed.data, version }] : [];
        });
        expect(tasks.map(task => task.title).sort()).toEqual(['Draft the change', 'Verify the draft']);
        const active = tasks.find(task => task.title === 'Draft the change')!;
        const upcoming = tasks.find(task => task.title === 'Verify the draft')!;
        expect(active).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'workflow-draft' } });
        expect(upcoming.blockedBy).toEqual([active.id]);
        expect(starts).toEqual(['workflow:draft']);
        const take = () => execute('tasks.internal.transition', {
            taskId: upcoming.id, expectedVersion: upcoming.version, state: 'started',
            claim: { kind: 'take', takeKey: 'take-verify', attemptBinding: { sessionId: 'task-verify' } },
        });
        expect(await take()).toMatchObject({ status: 'refused', reason: 'task_not_ready' });

        // A person can mark the saved Task complete while its Workflow step still has the floor.
        expect(await execute('tasks.internal.transition', { taskId: active.id, expectedVersion: active.version, state: 'completed' }))
            .toMatchObject({ status: 'applied', todo: { state: 'completed' } });
        const taken = await take();
        if (taken.status === 'applied' && 'todo' in taken && taken.todo.attemptBinding?.sessionId === 'task-verify') starts.push('task:verify');
        expect.soft(taken).toMatchObject({ status: 'refused', reason: 'task_claimed' });
        expect(store.list().find(row => row.blockId === 'draft')).toMatchObject({ lifecycle: 'running' });
    } finally {
        finishFirst.resolve();
        outcome = await running;
    }
    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(starts.filter(start => start.endsWith(':verify'))).toHaveLength(1);
});

it.each(['finish', 'stop', 'takeover', 'loop', 'edit', 'question', 'answer', 'race'] as const)('refreshes five saved Workflow Tasks in place (%s)', async scenario => {
    const stopping = scenario === 'stop' || scenario === 'takeover';
    const loop = scenario === 'loop';
    const takeover = scenario === 'takeover';
    const { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } =
        await import('../../../../../cli/src/daemon/workflows/workflowCoordinator.testkit');
    const { mount, home } = await setup();
    const run = createWorkflowRunSummaryFixture({
        id: 'release-run', ownerAccountId: 'owner', origin: { kind: 'direct', originSessionId: 'lead' }, startedBy: 'agent',
    });
    const step = (id: string) => ({
        kind: 'step' as const, id, name: id, document: { text: id, references: [], attachments: [] },
        input: [], result: { kind: 'text' as const },
    });
    const definition = createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        blocks: [step('brief'), step('draft'), loop ? {
            kind: 'loop', id: 'verify', name: 'verify',
            repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [step('repeat')],
        } : step('verify'), step('send'), step('close')],
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const firstStarted = createDeferred<void>();
    const finishFirst = createDeferred<void>();
    const fourthStarted = createDeferred<void>();
    const finishFourth = createDeferred<void>();
    const secondRepetitionStarted = createDeferred<void>();
    const finishSecondRepetition = createDeferred<void>();
    let repetitions = 0;
    const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async ({ step, beforeInputAdmission, onInputAccepted }) => {
            await beforeInputAdmission(step.name);
            await onInputAccepted({ kind: 'session', sessionId: `worker-${step.id}`, localInputId: step.id });
            if (step.id === 'draft') {
                firstStarted.resolve();
                await finishFirst.promise;
            }
            if (step.id === 'repeat' && ++repetitions === 2) {
                secondRepetitionStarted.resolve();
                await finishSecondRepetition.promise;
            }
            if (step.id === 'send' && stopping) {
                fourthStarted.resolve();
                await finishFourth.promise;
                return { kind: 'cancelled' };
            }
            return { kind: 'completed', result: `Result from ${step.id}` };
        },
    });
    getRun.mockReturnValue({ ok: true, result: WorkflowRunGetResultV1Schema.parse({
        run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
        acceptedContext: {
            startedBy: 'agent', source: { kind: 'inline' }, inputs: {},
            machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: run.origin,
        },
    }) });
    history.mockImplementation(async () => {
        const rows = await Promise.all(store.list().map(row => store.readInvocationBindingRow(row.recordId)));
        const parentRevision = store.list().some(row => row.blockId === 'close' || row.blockId === 'send') ? 2 : 1;
        const root = rows.find(row => row?.index.parentRecordId)?.index.parentRecordId;
        if (root && !rows.some(row => row?.index.id === root)) rows.unshift(await store.readInvocationBindingRow(root));
        const invocationDetails = rows.flatMap(row => row ? [WorkflowInvocationDetailV1Schema.parse({ ...row, parentRevision })] : []);
        return { ok: true, result: { invocations: invocationDetails.map(({ index }) => index), invocationDetails, parentRevision } };
    });

    const rows = new Map<string, { key: string; value: unknown; version: number }>();
    let beforeMutation: (() => Promise<void>) | undefined;
    const port: AccountJsonKvCollectionPort = {
        read: async key => rows.get(key) ?? { value: null, version: -1 },
        list: async () => [...rows.values()],
        mutate: async mutations => {
            const intervene = beforeMutation;
            beforeMutation = undefined;
            await intervene?.();
            const errors = mutations.flatMap(row => {
                const current = rows.get(row.key) ?? { key: row.key, value: null, version: -1 };
                return current.version === row.version ? [] : [current];
            });
            if (errors.length) return { success: false, errors };
            const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
            for (const row of results) rows.set(row.key, row);
            return { success: true, results };
        },
    };
    const scope = { serverId: home.homes.home!.id, accountId: 'owner' };
    const execute = (actionId: 'tasks.internal.create' | 'tasks.internal.transition' | 'tasks.internal.edit', input: unknown) =>
        executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused',
            acceptanceAuthor: { kind: 'person', accountId: scope.accountId } });
    write.mockImplementation(async input => ({ ok: true, result: InternalTaskPlanCreateAppliedSchema.parse(
        await execute('tasks.internal.create', input),
    ) }));
    const running = coordinator.run({ runId: run.id, definition, inputs: {}, originSessionId: 'lead',
        executionTarget: { kind: 'session' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    });
    try {
        await Promise.race([firstStarted.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
        const screen = await mount(work('lead', { managedRuns: [{ run, title: 'Release', word: 'Running' }], reportSessions: [] }));
        const readTasks = () => [...rows.values()].flatMap(({ value, version }) => {
            const parsed = TodoItemV1Schema.safeParse(value);
            return parsed.success && !parsed.data.group ? [{ ...parsed.data, version }] : [];
        });
        await screen.save();
        await vi.waitFor(() => expect(readTasks()).toHaveLength(5));
        await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
        expect(screen.findHostByTestId(SAVE)?.props.accessibilityLabel).toBe('Save as tasks');
        const first = readTasks();
        expect(first.find(task => task.title === 'draft')).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'worker-draft' } });
        expect(first.find(task => task.title === 'verify')).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'lead', runId: run.id } });
        const verify = first.find(task => task.title === 'verify')!;
        const verifyKey = `todo.${verify.id}`;
        const originalOrder = TodoIndexV1StoredSchema.parse(rows.get('todo.index')?.value).undoneOrder;
        const editVerify = async () => {
            expect(await execute('tasks.internal.edit', { taskId: verify.id, expectedVersion: verify.version,
                fields: { title: 'Verify the owner’s way', notes: 'Keep my note' } })).toMatchObject({ status: 'applied' });
        };
        if (scenario === 'edit') await editVerify();
        if (scenario === 'question' || scenario === 'answer') {
            // Use the canonical question transition at this fixture's Account persistence boundary.
            const current = rows.get(verifyKey)!;
            const opened = changeTodoAskV1(TodoItemV1Schema.parse(current.value), { ask: 'reviewer' }, 'owner', Date.now());
            if (!opened.ok) throw new Error(opened.reason);
            const question = scenario === 'answer'
                ? changeTodoAskV1(opened.todo, 'take', 'reviewer', Date.now()) : opened;
            if (!question.ok) throw new Error(question.reason);
            expect(await port.mutate([{ ...current, value: question.todo }])).toMatchObject({ success: true });
        }
        const beforeResave = rows.get(verifyKey);
        finishFirst.resolve();
        if (loop) {
            await Promise.race([secondRepetitionStarted.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
            await screen.pressByTestIdAsync(CLOSE);
            await screen.save();
            await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
            expect(readTasks().filter(task => task.title === 'verify')).toEqual([
                expect.objectContaining({ id: first.find(task => task.title === 'verify')!.id, state: 'started', attemptBinding: { sessionId: 'lead', runId: run.id } }),
            ]);
            finishSecondRepetition.resolve();
        }
        if (stopping) {
            await Promise.race([fourthStarted.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
            if (takeover) {
                for (const id of ['brief', 'draft', 'verify']) {
                    const task = first.find(task => task.title === id)!;
                    const changed = await execute('tasks.internal.transition', { taskId: task.id, expectedVersion: task.version, state: 'completed' });
                    expect(changed).toMatchObject({ status: 'applied' });
                }
                const fourth = first.find(task => task.title === 'send')!;
                expect(await execute('tasks.internal.transition', {
                    taskId: fourth.id, expectedVersion: fourth.version, state: 'started',
                    claim: { kind: 'take', replaceAttempt: { sessionId: 'lead', runId: run.id },
                        attemptBinding: { sessionId: 'other-worker' } },
                })).toMatchObject({ status: 'applied' });
            }
            finishFourth.resolve();
        }
        const outcome = await running;
        const state = stopping ? 'cancelled' : 'succeeded';
        expect(outcome).toMatchObject({ state });
        storage.getState().applyWorkflowRunListPage({ scope, windowId: 'automationLatest', runs: [{ ...run, state, revision: 2 }], nextCursor: null, mode: 'replace' });
        await screen.show(work('lead', { managedRuns: [{ run: { ...run, state }, title: 'Release', word: 'Ended' }], reportSessions: [] }));
        expect(screen.findHostByTestId(SAVE)?.props.accessibilityLabel).toBe('Save as tasks');
        await screen.pressByTestIdAsync(CLOSE);
        if (scenario === 'race') beforeMutation = editVerify;
        await screen.save();
        await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(loop ? 3 : 2));
        await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
        const second = readTasks();
        expect(second.map(task => task.id)).toEqual(first.map(task => task.id));
        expect([...rows.values()].filter(({ value }) => TodoItemV1Schema.safeParse(value).data?.group)).toHaveLength(1);
        if (takeover) {
            expect(second.find(task => task.title === 'send')).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'other-worker' } });
            expect(second.find(task => task.title === 'verify')).toMatchObject({ state: 'completed' });
        } else {
            for (const title of stopping ? ['draft', 'verify'] : ['draft', 'verify', 'send', 'close']) {
                if (title === 'verify' && (scenario === 'question' || scenario === 'answer')) {
                    expect(beforeResave?.value).toMatchObject({
                        state: 'started', attemptBinding: { sessionId: 'lead', runId: run.id },
                        ask: { to: 'reviewer', ...(scenario === 'answer' ? { answer: 'taken' } : {}) },
                    });
                    expect(rows.get(verifyKey)).toEqual(beforeResave);
                    continue;
                }
                if (title === 'verify' && (scenario === 'edit' || scenario === 'race')) {
                    expect(second.find(task => task.id === verify.id)).toMatchObject({
                        title: 'Verify the owner’s way', notes: 'Keep my note',
                        state: 'ready_for_review', report: 'Result from verify',
                        settledClaim: { attempt: { sessionId: 'worker-verify' } },
                    });
                    expect(second.find(task => task.id === verify.id)?.owner).toEqual(verify.owner);
                    expect(rows.get('todo.index')?.value).toMatchObject({
                        undoneOrder: originalOrder,
                    });
                    continue;
                }
                if (loop && title === 'verify') {
                    expect(repetitions).toBe(2);
                    expect(second.find(task => task.title === title)).toMatchObject({
                        state: 'ready_for_review', settledClaim: { attempt: { sessionId: 'lead', runId: run.id } },
                    });
                    continue;
                }
                expect(second.find(task => task.title === title)).toMatchObject({
                    state: 'ready_for_review', report: `Result from ${title}`, settledClaim: { attempt: { sessionId: `worker-${title}` } },
                });
            }
        }
    } finally {
        finishFirst.resolve();
        finishFourth.resolve();
        finishSecondRepetition.resolve();
        await running;
    }
});

it('leaves all Work unsaved if the Run history cannot be read and reads again on retry', async () => {
    const { mount } = await setup();
    const { projection } = mountWorkflowWork({ otherWork: true });
    history.mockRejectedValueOnce(new Error('Cannot open Run history'));
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.nothingAdded')));
    expect(write).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(AGAIN);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 4, working: 2, review: 1, open: 0, waiting: 1, needsYou: 0 })));
    expect(history).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
});

it('saves an unevaluated repeat as one authored waiting part', async () => {
    const { mount } = await setup();
    const { projection, run } = mountWorkflowWork({ repeat: true });
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 3, working: 1, review: 1, open: 0, waiting: 1, needsYou: 0 })));
    const { plan } = InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]);
    expect(plan.tasks).toHaveLength(3);
    const repeat = plan.tasks[2]!;
    expect(repeat).toMatchObject({ title: 'Refine until ready', blockedBy: [plan.tasks[1]!.id] });
    expect(repeat.work).toEqual({ state: 'working', attempt: { sessionId: 'lead', runId: run.id } });
    expect(repeat.endedAttempt).toBeUndefined();
});

it('leaves a coming step open when the Run stopped before the save read', async () => {
    const { mount } = await setup();
    const { projection } = mountWorkflowWork({ stopped: true });
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
    const { plan } = InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]);
    const [finished, stopped, upcoming] = plan.tasks;
    expect(finished?.work?.state).toBe('returned');
    expect(stopped?.endedAttempt).toEqual({ sessionId: 'worker-1' });
    expect(upcoming).toMatchObject({ title: 'Verify the draft', blockedBy: [stopped!.id] });
    expect(upcoming?.work).toBeUndefined();
});

it('omits a skipped step while the Run still holds later work', async () => {
    const { mount } = await setup();
    const { projection, run, setHistory } = mountWorkflowWork({ extraSteps: 1 });
    setHistory('skipped');
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
    const { plan } = InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]);
    expect(plan.tasks.map(({ title }) => title)).toEqual(['Read the brief', 'Draft the change', 'Step 4']);
    expect(plan.tasks[2]).toMatchObject({
        blockedBy: [plan.tasks[1]!.id], work: { state: 'working', attempt: { sessionId: 'lead', runId: run.id } },
    });
});

it('writes all twenty Workflow Tasks in one save', async () => {
    const { mount } = await setup();
    const { projection, run } = mountWorkflowWork({ extraSteps: 17 });
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.findHostByTestId(CLOSE)).toBeTruthy());
    expect(write).toHaveBeenCalledTimes(1);
    const { plan } = InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]);
    expect(plan.tasks).toHaveLength(20);
    const [finished, running, ...upcoming] = plan.tasks;
    expect(finished?.work?.state).toBe('returned');
    expect(running?.work?.attempt).toEqual({ sessionId: 'worker-1' });
    expect(upcoming.map(({ work }) => work)).toEqual(Array.from({ length: 18 }, () => ({
        state: 'working', attempt: { sessionId: 'lead', runId: run.id },
    })));
});

it('checks a lost reply using the original offer without writing a second time', async () => {
    const { mount, success, listed } = await setup();
    list.mockResolvedValueOnce(listed([task('outside-task', {
        state: 'started', claimedAt: 2, attemptBinding: { sessionId: 'checks' },
    })]));
    write.mockImplementationOnce(async input => {
        const committed = success(input);
        read.mockResolvedValueOnce(committed);
        throw new TypeError('Connection lost after the Task Action committed');
    });
    const screen = await mount(work('lead', { reportSessions: TWO_HELPERS }));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveUnsure')));
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks).toMatchObject([
        { id: 'session:build' }, { id: 'session:checks', representedBy: { ownerAccountId: 'owner', taskId: 'outside-task' } },
    ]);
    expect(screen.findHostByTestId(CLOSE)).toBeNull();
    expect(screen.findHostByTestId(CHECK)).toBeTruthy();

    await screen.show(work('lead', { reportSessions: [report('build', 'Build', 'completed', 1), report('deploy', 'Deploy', 'in_progress', 2)] }));
    await screen.save();
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(CHECK);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    expect(screen.lineText()).not.toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 }, true));
    expect(read.mock.calls).toEqual([write.mock.calls[0]]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.findHostByTestId(CLOSE)).toBeTruthy();
});

it('reads the saved review Task into the mounted Work inventory when Check save confirms a lost reply', async () => {
    const { lead, mount, success } = await setup();
    const serverId = lead.serverId!;
    const taskId = 'saved-session:build';
    const controller = new AbortController();
    const accountLifetime = { ...createWorkItemsAccountFixture(serverId, controller.signal).accountLifetime,
        scope: { serverId, accountId: 'owner' } };
    const fixture = createExternalWorkItemsPluginFixture({
        [taskId]: { title: 'Build', category: null, linkedSessions: [{ serverId, sessionId: lead.id }],
            task: { address: { ownerAccountId: 'owner', taskId }, state: 'ready_for_review', returnedBy: { sessionId: 'build' } } },
    });
    const pluginId = fixture.plugin.manifest.id;
    const contributes = PluginContributesV2Schema.parse(fixture.plugin.manifest.contributes);
    const executionOrigin = { serverIdentityId: 'srv_server1', materializationRef: { pluginId, machineId: 'machine', materializationId: 'materialization' } };
    const index = createPluginUiClientExecutableRegistrationIndex();
    const registration = index.createScope({ pluginId, contributes, target: { ...fixture.client, platform: 'web' }, executionOrigin,
        occurrenceId: 'current', pluginVersion: '1.0.0', authority: { serverId, machineId: 'machine' }, accountLifetime,
        lifecycle: { signal: controller.signal, isCurrent: accountLifetime.isCurrent } });
    let committed = false;
    let reads = 0;
    registration.api.workItems.register('work-items', { ...fixture.runtime,
        findLinked: request => {
            reads += 1;
            return committed ? fixture.runtime.findLinked(request) : Promise.resolve({ itemIds: [], complete: true });
        },
    });
    registration.commit();
    let latest: BoardTaskItems | undefined;
    const visit = subscribeBoardTaskItems({ serverId, refs: [], sessions: [{ serverId, sessionId: lead.id }], sources: [{
        id: `${pluginId}/work-items`, pluginId, pluginVersion: '1.0.0', occurrenceId: 'current',
        definition: contributes.workItems[0]!, executionOrigin,
    }], platform: 'web', reader: index, signal: controller.signal }, items => { latest = items; });
    onTestFinished(async () => { visit.stop(); controller.abort(); await registration.unwind(); });
    const projectedPieces = () => latest && projectSessionWorkTaskPieces({ sessionId: lead.id, scope: accountLifetime.scope, items: latest, links: [] });
    await vi.waitFor(() => expect(latest?.complete).toBe(true));
    expect(projectedPieces()).toBeUndefined();
    const screen = await mount(work(lead.id, { reportSessions: [report('build', 'Build', 'completed', 1)] }), false, {
        sessionId: lead.id, scope: accountLifetime.scope, items: { ...latest!, refresh: () => { void visit.refresh(); } }, links: [],
    });

    write.mockImplementationOnce(async input => {
        committed = true;
        read.mockResolvedValueOnce(success(input));
        throw new TypeError('Connection lost after the Home committed');
    });
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveUnsure')));
    expect(reads).toBe(1);
    expect(projectedPieces()).toBeUndefined();

    await screen.pressByTestIdAsync(CHECK);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 1, working: 0, open: 0 })));
    await vi.waitFor(() => expect(projectedPieces()?.[0]).toMatchObject({
        ref: { kind: 'task', taskId }, classification: { state: 'ready_for_review' }, workerKeys: ['session:build'],
    }));
    expect(reads).toBe(2);
    expect(write).toHaveBeenCalledTimes(1);
});

it('does not count a failed helper offered again after another helper was saved', async () => {
    const { mount, success, listed } = await setup();
    const retry = report('retry', 'Retry', 'failed', 2);
    const screen = await mount(work('lead', { reportSessions: [report('build', 'Build', 'in_progress', 1), retry] }));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 2, needsYou: 0, review: 0, working: 1, open: 0, waiting: 1 })));
    const build = { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved-session:build' },
        title: 'Build', classification: { state: 'started' }, workerKeys: ['session:build'] } as const;
    const deploy = { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved-session:deploy' },
        title: 'Deploy', classification: { state: 'started' }, workerKeys: ['session:deploy'] } as const;
    const reportSessions = [report('build', 'Build', 'in_progress', 1), retry, report('deploy', 'Deploy', 'in_progress', 4)];
    const savedBuild = task('saved-session:build', { state: 'started', attemptBinding: { sessionId: 'build' } });
    const savedDeploy = task('saved-session:deploy', { state: 'started', attemptBinding: { sessionId: 'deploy' } });
    list.mockResolvedValueOnce(listed([savedBuild])).mockResolvedValueOnce(listed([savedBuild, savedDeploy]));
    write.mockImplementation(input => {
        const reply = success(input);
        return { ...reply, result: { ...InternalTaskPlanCreateAppliedSchema.parse(reply.ok && reply.result),
            jobTaskId: 'job', alreadySaved: ['session:retry'] } };
    });
    await screen.show(work('lead', { reportSessions, pieceSources: [build] }));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 }, true)));
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[1]?.[0]).plan.tasks).toMatchObject([
        { id: 'session:build', representedBy: { ownerAccountId: 'owner', taskId: 'saved-session:build' } },
        { id: 'session:retry' }, { id: 'session:deploy' },
    ]);

    await screen.show(work('lead', { reportSessions, pieceSources: [build, deploy] }));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.workAlreadySaved')));
    expect(write).toHaveBeenCalledTimes(3);
});

it('drops the line on both Session and Account changes while a reply is in flight', async () => {
    const { home, mount, next, success } = await setup();
    const screen = await mount();
    const inFlight = async () => {
        const reply = createDeferred<ActionExecuteResult>();
        write.mockImplementationOnce(() => reply.promise);
        await screen.save();
        expect(screen.findHostByTestId(LINE)).toBeTruthy();
        const [input] = write.mock.lastCall!;
        return () => act(async () => { reply.resolve(success(input)); await reply.promise; });
    };
    const finishLead = await inFlight();
    await screen.show(work(next.id), { session: next });
    expect(screen.findHostByTestId(LINE)).toBeNull();
    await finishLead();
    expect(screen.findHostByTestId(LINE)).toBeNull();

    const finishNext = await inFlight();
    await act(async () => { await home.switchAccount('home', 'colleague'); });
    await vi.waitFor(() => {
        expect(screen.findHostByTestId(LINE)).toBeNull();
        expect(screen.findHostByTestId(SAVE)).toBeTruthy();
    });
    await finishNext();
    expect(screen.findHostByTestId(LINE)).toBeNull();

    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    expect(write.mock.calls.map(([, accountId]) => accountId)).toEqual(['owner', 'owner', 'colleague']);
});

it('does not save the old press again when the person comes back to the Session', async () => {
    const { mount, next } = await setup();
    const screen = await mount();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    const reads = list.mock.calls.length;

    await screen.show(work(next.id), { session: next });
    await screen.show(work('lead', { reportSessions: [report('build', 'Build', 'in_progress', 1), report('notes', 'Write notes', 'in_progress', 2)] }));

    expect(screen.findHostByTestId(LINE)).toBeNull();
    expect(list.mock.calls.length).toBe(reads);
    expect(write).toHaveBeenCalledTimes(1);

    await screen.save();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.lastCall![0]).toMatchObject({ plan: { tasks: expect.arrayContaining([expect.objectContaining({ title: 'Write notes' })]) } });
});

it('shows an older Action owner rejecting an unsupported Work save field as a refusal', async () => {
    const { mount } = await setup();
    write.mockResolvedValueOnce({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
        details: { issues: [{ code: 'unrecognized_keys', path: ['plan', 'tasks', 0] }] } });
    const screen = await mount();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.nothingAdded')));
    expect(screen.findHostByTestId(CHECK)).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
});

it('lets the person press Save tasks again after a refusal or a Check save that finds nothing', async () => {
    const { mount } = await setup();
    write.mockResolvedValueOnce({ ok: false, errorCode: 'task_conflict', error: 'Request declined', effectAttempted: false });
    write.mockRejectedValueOnce(new TypeError('Connection lost before the Task Action committed'));
    read.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'task_plan_not_saved' } });
    const screen = await mount();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveConflict')));
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.lineText()).toContain(t('session.planOutput.nothingAdded'));
    expect(screen.findHostByTestId(CHECK)).toBeNull();

    await screen.pressByTestIdAsync(AGAIN);
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveUnsure')));
    expect(write.mock.calls).toEqual([write.mock.calls[0], write.mock.calls[0]]);

    await screen.show(work('lead', { reportSessions: [report('build', 'Build', 'in_progress', 1), report('deploy', 'Deploy', 'in_progress', 2)] }));
    await screen.pressByTestIdAsync(CHECK);
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.notSaved')));
    expect(read.mock.calls).toEqual([write.mock.calls[1]]);
    expect(write).toHaveBeenCalledTimes(2);

    await screen.pressByTestIdAsync(AGAIN);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 2, needsYou: 0, review: 0, working: 2, open: 0 })));
    expect(write).toHaveBeenCalledTimes(3);
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[2]?.[0]).plan.tasks.map(task => task.id)).toEqual([
        'session:build', 'session:deploy',
    ]);
    expect(screen.findHostByTestId(AGAIN)).toBeNull();
});

it('holds the pressed offer until its save Account binds and sends it once', async () => {
    const { mount } = await setup();
    const screen = await mount(work('lead'), true);
    await screen.save();
    expect(screen.lineText()).toContain(t('session.planOutput.savingTasks', { count: 1 }));
    expect(screen.findHostByTestId(AGAIN)).toBeNull();
    expect(write).not.toHaveBeenCalled();

    const changed = work('lead', { reportSessions: [report('deploy', 'Deploy', 'in_progress', 2)] });
    await screen.show(changed);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    await screen.show(changed);
    expect(write).toHaveBeenCalledTimes(1);
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks.map(task => task.id)).toEqual(['session:build']);
});

it('offers neither the action nor the line for Work outside the viewer’s own Session', async () => {
    const { mount } = await setup();
    const projection = work('lead');
    const screen = await mount(projection);
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));

    await screen.show(projection, { own: false });
    expect(screen.findHostByTestId(SAVE)).toBeNull();
    expect(screen.findHostByTestId(LINE)).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
});

type TaskSnapshot = ReturnType<typeof InternalTaskSnapshotSchema.parse>;

function task(id: string, facts: Partial<TaskSnapshot>): TaskSnapshot {
    return { id, title: id, done: false, state: 'unstarted', createdAt: 1, updatedAt: 2, ...facts };
}

const TWO_HELPERS = [report('build', 'Build', 'in_progress', 1), report('checks', 'Checks', 'in_progress', 2)];

it.each(['unloaded', 'stale'] as const)('reads current Tasks on press when Work’s list is %s', async mode => {
    const { lead, mount, listed } = await setup();
    const earlier = { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'outside-task' },
        title: 'Checks', classification: { state: 'unstarted' }, assignedKey: 'session:checks' } as const;
    const screen = await mount(work(lead.id, { reportSessions: TWO_HELPERS,
        pieceSources: mode === 'stale' ? [earlier] : undefined }));
    const current = createDeferred<ActionExecuteResult>();
    list.mockReturnValueOnce(current.promise);
    expect(list).not.toHaveBeenCalled();

    await screen.save();
    expect(screen.lineText()).toContain(t('session.planOutput.savingTasks', { count: 2 }));
    await screen.save();
    expect(list.mock.calls).toEqual([[{}, 'owner', lead.serverId]]);
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
        current.resolve(listed([
            task('outside-task', { state: 'started', claimedAt: 2, attemptBinding: { sessionId: 'checks' } }),
            task('assignment-only', { assignee: { kind: 'session', sessionId: 'build' } }),
        ]));
        await current.promise;
    });

    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    expect(write).toHaveBeenCalledTimes(1);
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks).toMatchObject([
        { id: 'session:build' }, { id: 'session:checks', representedBy: { ownerAccountId: 'owner', taskId: 'outside-task' } },
    ]);
});

it.each(['failed', 'refused'] as const)('refuses to write after a %s Task read and reads again on retry', async failure => {
    const { mount } = await setup();
    if (failure === 'failed') {
        list.mockRejectedValueOnce(new TypeError('Connection lost reading Tasks'));
    } else {
        list.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'action_denied' } });
    }
    const screen = await mount();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.saveRefused')));
    expect(write).not.toHaveBeenCalled();
    expect(screen.findHostByTestId(CLOSE)).toBeTruthy();

    await screen.pressByTestIdAsync(AGAIN);
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    expect(list).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
});

it('shows that nothing was added when all pressed helpers already stand on Tasks', async () => {
    const { mount, listed } = await setup();
    list.mockResolvedValueOnce(listed([
        task('earlier-work', { state: 'ready_for_review', lastReturned: { by: { sessionId: 'build' }, version: 2 } }),
        task('current-work', { state: 'started', claimedAt: 2, attemptBinding: { sessionId: 'checks' },
            lastReturned: { by: { sessionId: 'unrelated' }, version: 1 } }),
    ]));
    const screen = await mount(work('lead', { reportSessions: TWO_HELPERS }));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.workAlreadySaved')));
    expect(list).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
    expect(screen.findHostByTestId(CLOSE)).toBeTruthy();
});


const delegatedRun = (runId: string): SessionSubagent => ({
    id: `execution_run:${runId}`, kind: 'execution_run', status: 'succeeded',
    display: { title: runId }, transcript: {}, runRef: { runId, intent: 'delegate' }, recipient: null,
    capabilities: { canOpen: false, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: true },
    timestamps: {},
});

it('saves delegated Runs and leaves Runs with an unrecognized intent out of the Task plan', async () => {
    const { mount } = await setup();
    const projection = work('lead', { reportSessions: [], agentEntries: ['delegated', 'unrecognized'].map(id => ({
        id, kind: 'execution_run', status: 'succeeded', title: id, metaDetail: null, startedAtMs: 1, endedAtMs: 2,
        provenance: 'local', detailState: 'loaded', parentId: null, runId: id, sidechainId: null, subagentId: id, attentionKinds: [],
    })) });
    const screen = await mount(projection, false, undefined, id => id === 'delegated' ? delegatedRun(id) : {
        ...delegatedRun(id), runRef: { runId: id, intent: 'retired_intent' },
    });
    await screen.save();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks.map(task => task.id))
        .toEqual([savedWorkRunNameV1('delegated')]);
});

it('sends an ended Run once and shows nothing added when the reply already names it', async () => {
    const { mount, listed, success } = await setup();
    const run = (id: string, status: 'running' | 'succeeded' | 'failed', endedAtMs: number | null): WorkProjectionInput['agentEntries'][number] => ({
        id, kind: 'execution_run', status, title: id, metaDetail: null, startedAtMs: 1, endedAtMs,
        provenance: 'local', detailState: 'loaded', parentId: null, runId: id, sidechainId: null, subagentId: id, attentionKinds: [],
    });
    const todos = [
        task('saved-working', { state: 'started', attemptBinding: { sessionId: 'lead', runId: 'run-working' }, runLink: { sessionId: 'lead', runId: 'run-working' } }),
        task('saved-returned', { state: 'ready_for_review', lastReturned: { by: { sessionId: 'lead', runId: 'run-returned' }, version: 1 }, runLink: { sessionId: 'lead', runId: 'run-returned' } }),
        task('saved-ended', { state: 'unstarted' }),
    ];
    list.mockResolvedValueOnce(listed(todos));
    write.mockImplementationOnce(input => {
        const reply = success(input);
        if (!reply.ok) return reply;
        return { ...reply, result: { ...InternalTaskPlanCreateAppliedSchema.parse(reply.result), alreadySaved: ['run:run-ended'] } };
    });
    const projection = work('lead', { reportSessions: [], agentEntries: [
        run('run-working', 'running', null), run('run-returned', 'succeeded', 2), run('run-ended', 'failed', 3),
    ], pieceSources: [
        { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved-working' }, title: 'run-working', classification: { state: 'started' as const }, workerRunId: 'run-working', workerKeys: ['agent:run-working'] },
        { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved-returned' }, title: 'run-returned', classification: { state: 'ready_for_review' as const }, workerRunId: 'run-returned', workerKeys: ['agent:run-returned'] },
    ] });
    const screen = await mount(projection, false, undefined, id => delegatedRun(id));
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(t('session.planOutput.nothingAdded')));
    expect(write).toHaveBeenCalledTimes(1);
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks.map(task => task.id)).toContain(savedWorkRunNameV1('run-ended'));
});

it('saves once when the Task list contains an unreadable Task', async () => {
    const { lead, mount } = await setup();
    list.mockResolvedValueOnce({ ok: true, result: {
        status: 'ok', scope: { serverId: lead.serverId, accountId: 'owner' }, todos: [], undoneOrder: [], completedOrder: [],
        unavailableTasks: [{
            ownerAccountId: 'colleague', taskId: 'outside-task', error: 'task_content_unavailable', reason: 'recipient_key_pending',
        }],
    } });
    const screen = await mount();
    await screen.save();
    await vi.waitFor(() => expect(screen.lineText()).toContain(savedText({ count: 1, needsYou: 0, review: 0, working: 1, open: 0 })));
    expect(list).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(InternalTaskPlanCreateInputSchema.parse(write.mock.calls[0]?.[0]).plan.tasks.map(({ id }) => id)).toEqual(['session:build']);
});

it('drops the line and skips the write when the Account changes during the Task read', async () => {
    const { home, mount, listed } = await setup();
    const current = createDeferred<ActionExecuteResult>();
    list.mockReturnValueOnce(current.promise);
    const screen = await mount();
    await screen.save();
    expect(screen.lineText()).toContain(t('session.planOutput.savingTasks', { count: 1 }));
    await act(async () => { await home.switchAccount('home', 'colleague'); });
    await vi.waitFor(() => {
        expect(screen.findHostByTestId(LINE)).toBeNull();
        expect(screen.findHostByTestId(SAVE)).toBeTruthy();
    });
    await act(async () => { current.resolve(listed()); await current.promise; });
    expect(write).not.toHaveBeenCalled();
    expect(screen.findHostByTestId(LINE)).toBeNull();
});
import { savedWorkRunNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
