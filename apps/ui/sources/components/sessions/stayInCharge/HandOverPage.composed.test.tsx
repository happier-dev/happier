import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAnsweredMachineFixture, createOwnMachineReadResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { Pressable } from 'react-native';
import { projectSessionWorkTaskPieces } from '@/components/sessions/work/sessionWorkTaskItems';
import { projectWorkPieces, type WorkPiece } from '@/components/sessions/work/workPieces';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { useSaveWorkAsTasks } from '@/components/sessions/work/useSaveWorkAsTasks';
import { WorkTasksPressProvider } from '@/components/sessions/work/workTasksPress';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding, useServerCredentialAccountScopes } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { changeTodoAskV1, createTodoItemV1, handoverTodoSavedLeadV1, readTodoLeadSessionIdV1, TodoAskChangeV1Schema, TodoItemV1StoredSchema, type TodoItemV1, updateTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import {
    buildTaskAddressKeyV1, TaskAccessGrantRemoveRequestV1Schema, TaskAccessGrantSetRequestV1Schema, type TaskAccessGrantRowV1,
} from '@happier-dev/protocol/todos/taskResourceV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { InternalTaskListOutputSchema, TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { Modal } from '@/modal';
import { RawRecordSchema } from '@happier-dev/session-core/raw';
import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';

installDisconnectedServerSocketBoundary();
// The person picker is the App's own; here it answers with whom somebody picked.
const pickPerson = vi.hoisted(() => vi.fn());
// The Discussion request boundary captures the exact Task, text and id delivered by the page.
const postedNote = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ kind: 'succeeded' as const })));
vi.mock('@/sync/api/discussions/discussionActions', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/api/discussions/discussionActions')>();
    return { ...actual, createDiscussionClient: (options: Parameters<typeof actual.createDiscussionClient>[0]) => ({
        ...actual.createDiscussionClient(options), post: postedNote,
    }) };
});
vi.mock('@/components/sessions/authoring/presentTaskParticipantSelection', () => ({ presentTaskParticipantSelection: pickPerson }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { SessionWorkSourcesProvider, useSessionWorkSources, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';

// The saved job's own call, which leaves for the Home; everything else keeps its real way.
const editJob = vi.hoisted(() => vi.fn());
let runHost: ReturnType<typeof createUiActionExecutorBoundary> | undefined;
let homeTask: ((action: string, input: unknown) => Promise<unknown>) | null = null;
const editOutcomes: unknown[] = [];
let useRealTaskEdits = false;
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...actual, createFrontDoorActionExecute: (): ReturnType<typeof actual.createFrontDoorActionExecute> => {
        const execute = actual.createFrontDoorActionExecute();
        const isRun = (action: string) => action.startsWith('workflow.run.') || action.startsWith('execution.run.');
        return Object.assign((async (action, ...rest) => {
            if (runHost && isRun(action)) return runHost.execute(action, ...rest);
            if (action === 'tasks.internal.edit') {
                if (!useRealTaskEdits) return editJob(...rest);
                const outcome = await execute(action, ...rest);
                editOutcomes.push(outcome);
                return outcome;
            }
            return homeTask && action.startsWith('tasks.internal.') ? homeTask(action, rest[0]) : execute(action, ...rest);
        }) as typeof execute, { confirmed: ((action, ...rest) => runHost && isRun(action)
            ? runHost.executeConfirmed(action, ...rest)
            : homeTask && action === 'tasks.internal.create' ? homeTask(action, rest[0]) : execute.confirmed(action, ...rest)) as typeof execute.confirmed });
    } };
});

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { EXECUTION_RUN_HANDOVER_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1, WORKFLOW_RUN_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunHandoverInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { WorkflowRunHandoverRequestV1Schema, WorkflowRunListRequestV1Schema, WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { projectWork } from '@/components/sessions/work/workProjection';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import { deriveAgentActivityEntries, toLocalAgentActivityEntry } from '@happier-dev/session-core/transcript';
import type { HandOverGood } from './HandOverBoard';
import { HandOverPage } from './HandOverPage';
import { changePersonTaskOffer, readPersonOfferTask, type PersonTaskActions } from './personTaskOffer';
import { t } from '@/text';

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previous: ReturnType<ReturnType<typeof getStorage>['getState']>;
const moved = new Map<string, unknown>();
const told: { localId: string; content: unknown }[] = [];
// The note passes through the real send, which reads the chat first.
const SLOW = { timeout: 15_000 };
let lostAnswers = 0;
/** What the old chat keeps, by the row's own id. */
const written: { url: string; localId: string; content: { v: unknown } }[] = [];
let refusals = 0;
const taskRows = new Map<string, ReturnType<typeof TaskResourceV1Schema.parse>>();
const taskDetailReads: string[] = [];
const taskGrants = new Map<string, Map<string, TaskAccessGrantRowV1>>();
let grantWriteFailure: (taskId: string) => boolean;
let taskReadFailure: (taskId: string) => boolean;
const base = stayInChargeWorkSources({ limited: false });
let work: SessionWorkSources = base;
/** What the page is given after `work` changed. */
let showWork: () => void = () => {};
function Work({ children }: { children: React.ReactNode }) {
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    showWork = again;
    return <SessionWorkSourcesProvider value={work}>{children}</SessionWorkSourcesProvider>;
}
/** The computers of this Home. */
let computers: ReturnType<typeof createPlainMachineRowFixture>[] = [];
/** A step of a Workflow among the person's own chats. */
let step = false;
const workOf = (facts: Partial<SessionWorkSources['projection']>): SessionWorkSources => ({ ...base, projection: { ...base.projection,
    sessions: base.projection.sessions.filter(({ open }) => open.kind === 'session' && ['page', 'tests'].includes(open.sessionId)), ...facts } });
const withSavedJob = (sources: SessionWorkSources, jobs = [{ id: 'job', title: 'Gift cards' }]): SessionWorkSources => {
    const linkedRefs = jobs.map(({ id }) => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id } }) as const);
    const items = new Map(linkedRefs.map((ref, index) => [buildWorkBoardItemKeyV1(ref), {
        title: jobs[index]!.title, task: { address: { ownerAccountId: 'account_a', taskId: ref.qualifiedId.id },
            savedTaskHandover: { leadSessionId: 'lead', expectedVersion: 4 } },
    }]));
    return { ...sources, taskItems: { sessionId: 'lead', scope: { serverId: 'home', accountId: 'account_a' },
        items: { linkedRefs, items } } as unknown as SessionWorkSources['taskItems'] };
};
const piece = (key: string, title: string, group: WorkPiece['group']): WorkPiece => ({ kind: 'piece', key, title, group,
    ref: { taskId: key } as unknown as WorkPiece['ref'], workerKeys: [], phase: null, picture: null });

beforeEach(async () => {
    await loadSyncSingletonForTests();
    previous = getStorage().getState();
    retireActiveServerAccountScopeLifetime();
    moved.clear();
    told.length = 0;
    lostAnswers = 0;
    written.length = 0;
    refusals = 0;
    useRealTaskEdits = false;
    taskRows.clear();
    taskDetailReads.length = 0;
    taskGrants.clear();
    grantWriteFailure = () => false;
    taskReadFailure = () => false;
    editOutcomes.length = 0;
    step = false;
    computers = [];
    work = workOf({});
    homeTask = null;
    runHost = undefined;
    pickPerson.mockReset();
    postedNote.mockClear();
    editJob.mockReset().mockResolvedValue({ ok: true, result: { status: 'applied' } });
    vi.mocked(Modal.show).mockClear();
    const request = createSessionReadBatchFetchBoundary(async (url, init) => {
        const { pathname: path, searchParams } = new URL(String(url));
        if (path === '/v1/tasks') {
            const selection = searchParams.get('selection');
            if (!selection) return Response.json({ tasks: [...taskRows.values()] });
            const { tasks } = JSON.parse(selection) as { tasks: { taskId: string }[] };
            return Response.json({ selectionApplied: true, tasks: tasks.flatMap(({ taskId }) => taskRows.get(taskId) ?? []) });
        }
        const grantsId = /^\/v1\/tasks\/account_a\/([^/]+)\/grants$/.exec(path)?.[1];
        if (grantsId && taskRows.has(grantsId)) {
            const grants = taskGrants.get(grantsId) ?? new Map<string, TaskAccessGrantRowV1>();
            if (!init?.method || init.method === 'GET') return Response.json({
                ownerAccountId: 'account_a', taskId: grantsId, access: 'owner', grants: [...grants.values()],
            });
            if (init.method === 'DELETE') {
                const { principal } = TaskAccessGrantRemoveRequestV1Schema.parse(JSON.parse(String(init.body)));
                return Response.json({ changed: principal.kind === 'account' && grants.delete(principal.accountId) });
            }
            if (grantWriteFailure(grantsId)) return Response.json({ error: 'task_access_forbidden' }, { status: 403 });
            const { principal, accessLevel } = TaskAccessGrantSetRequestV1Schema.parse(JSON.parse(String(init.body)));
            if (principal.kind !== 'account') throw new Error('Expected a direct grant');
            grants.set(principal.accountId, { principal, accessLevel, createdByAccountId: 'account_a', createdAt: 1, display: { name: null } });
            taskGrants.set(grantsId, grants);
            return Response.json({ changed: true });
        }
        if (path === '/v1/kv/bulk') return Response.json({ values: [] });
        const taskId = /^\/v1\/tasks\/account_a\/([^/]+)$/.exec(path)?.[1];
        const task = taskId && taskRows.get(taskId);
        if (task) {
            if (init?.method !== 'PUT') {
                taskDetailReads.push(task.taskId);
                if (taskReadFailure(task.taskId)) return Response.json({ error: 'task_storage_unavailable' }, { status: 503 });
                return Response.json(task);
            }
            const edit = TaskResourceMutateRequestV1Schema.parse(JSON.parse(String(init.body)));
            if (edit.expectedVersion !== task.version) return Response.json({ error: 'task_version_conflict' }, { status: 409 });
            const updated = TaskResourceV1Schema.parse({ ...task, content: edit.content, version: task.version + 1 });
            taskRows.set(task.taskId, updated);
            return Response.json(updated);
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            return Response.json(features);
        }
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (path === '/v1/user/profiles') return Response.json({ nextCursor: null, users: ['Sam', 'Bob', 'Ann'].map(firstName => ({ id: firstName.toLowerCase(), firstName, lastName: null, username: firstName.toLowerCase(), avatar: null, bio: null, status: 'friend', publicKey: null })) });
        const machines = computers.length > 0 ? createOwnMachineReadResponseFixture(computers, String(url), init) : null;
        if (machines) return machines;
        if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account_a' });
        const helper = /^\/v1\/sessions\/(page|tests)\/manager$/.exec(path)?.[1];
        if (helper) {
            const input = JSON.parse(String(init?.body)) as { managerSessionId: string };
            if (refusals > 0) { refusals -= 1; return Response.json({ error: 'unavailable' }, { status: 503 }); }
            moved.set(helper, input);
            return Response.json({ ok: true, sessionId: helper, managerSessionId: input.managerSessionId, attachedAt: 1 });
        }
        const row = /^\/v2\/sessions\/lead\/messages\/by-local-id\/(.+)$/.exec(path)?.[1];
        if (row) {
            const kept = written.find(({ localId }) => localId === decodeURIComponent(row));
            return kept ? Response.json({ message: { id: 'line', seq: 1, localId: kept.localId, createdAt: 1, updatedAt: 1, content: kept.content } }) : Response.json({}, { status: 404 });
        }
        if (/^\/v2\/sessions\/[^/]+\/messages$/.test(path) && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as (typeof written)[number];
            written.push({ url: path, localId: body.localId, content: body.content });
            return Response.json({ didWrite: true, message: { id: 'line', seq: 1, localId: body.localId, createdAt: 1 } });
        }
        if (path === '/v2/sessions/next-lead/pending' && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as { localId: string; requestedAction: unknown; content: unknown };
            told.push({ localId: body.localId, content: body.content });
            if (lostAnswers-- > 0) throw new TypeError('Failed to fetch');
            return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId }, didWrite: true });
        }
        if (path === '/v2/sessions') {
            const second = searchParams.get('cursor') === 'page-2';
            return Response.json({ nextCursor: second ? null : 'page-2', hasNext: !second,
                sessions: (second ? [...(step ? ['step'] : []), 'next-lead'] : ['lead', 'page', 'tests']).map(id => ({
                    ...createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(getStorage().getState().sessions[id] ?? createSessionFixture({ id })).session), ...(id === 'step' ? { origin: { kind: 'run_step', runId: 'run' } } : {}) })) });
        }
        if (path === '/v1/sessions/next-lead/turns') return Response.json({ v: 1, sessionId: 'next-lead', updatedAt: 1, turns: [] });
        const stored = path.startsWith('/v2/sessions/') ? getStorage().getState().sessions[path.split('/').at(-1)!] : undefined;
        return Response.json(stored ? createPlainSessionByIdResponseFixture(stored) : {});
    });
    account = await restoreServerAccountForTest({ serverUrl: 'https://hand-over.test', accountId: 'account_a', request });
    getStorage().setState({ profileScope: { serverId: account.home.id, accountId: 'account_a' }, sessions: Object.fromEntries(
        [createSessionFixture({ id: 'lead', serverId: account.home.id }), createSessionFixture({ id: 'next-lead', serverId: account.home.id, accessLevel: 'edit' }),
            ...['page', 'tests'].map(id => createSessionFixture({ id, serverId: account.home.id, manager: { sessionId: 'lead' } }))].map(session => [session.id, session])) });
    const state = getStorage().getState();
    if (!state.settingsScope) throw new Error('Expected the settings of this Home');
    state.applySettingsForScope(state.settingsScope, state.settings, 1);
});
afterEach(async () => { standardCleanup(); await account?.dispose(); retireActiveServerAccountScopeLifetime(); getStorage().setState(previous, true); });

async function handOver(before?: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>, offered = ['next-lead'], earlier?: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>) {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account of this chat');
    const screen = await renderScreen(<HandOverPage sessionId="lead" lifetime={lifetime} scopeId={null} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>
            <Work>{children}</Work></InjectedAuthProvider>,
    });
    await earlier?.(screen);
    // The cards are placed once the page knows its width.
    await act(async () => { screen.findByTestId('hand-over')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 704, height: 600 } } }); });
    await screen.pressByTestIdAsync('hand-over-choose');
    const chooser = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as {
        readPage: SessionSelectionPageReader; onSelectSession: (choice: { sessionId: string }) => void;
    };
    // The next lead stands on the second page: a chat this App hasn't loaded yet can still be found.
    const signal = new AbortController().signal;
    const first = await chooser.readPage.read(null, signal);
    const second = await chooser.readPage.read(first.nextCursor, signal);
    expect([...first.rows, ...second.rows].map(row => row.address.sessionId)).toEqual(offered);
    await act(async () => { chooser.onSelectSession({ sessionId: 'next-lead' }); });
    vi.mocked(Modal.show).mockClear();
    await before?.(screen);
    await screen.pressByTestIdAsync('hand-over-go');
    return screen;
}

it('hands every helper over and tells the new lead after one press, without asking again for each helper', async () => {
    const { sessions } = work.projection;
    // A step of a Workflow answers to its run: it isn't counted and doesn't move.
    work = workOf({ sessions: [...sessions, { ...sessions[0]!, key: 'session:photos', title: 'Take the photos', startedByRun: true, open: { kind: 'session', sessionId: 'photos' } }] });
    await handOver(async screen => { expect(screen.getTextContent()).not.toContain('Take the photos'); expect(screen.findByTestId('hand-over:helper:tests')).not.toBeNull(); expect(screen.findByTestId('hand-over:helper:photos')).toBeNull(); });
    await vi.waitFor(() => expect([...moved.keys()].sort()).toEqual(['page', 'tests']), SLOW);
    expect([...moved.values()]).toEqual(Array(2).fill(expect.objectContaining({ managerSessionId: 'next-lead', expectedManagerSessionId: 'lead' })));
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(Modal.show).not.toHaveBeenCalled();
});

it('asks once more when the answer about the note got lost, and never writes a second note', async () => {
    lostAnswers = 1;
    const screen = await handOver();
    await vi.waitFor(() => expect(told).toHaveLength(2), SLOW);
    expect(told[1]).toEqual(told[0]);
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:message:again')).toBeNull(), SLOW);
});

it('keeps the name of the note when the person tries again', async () => {
    lostAnswers = 2;
    const screen = await handOver();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:message:again')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over:message:again');
    await vi.waitFor(() => expect(told).toHaveLength(3), SLOW);
    expect(new Set(told.map(note => note.localId)).size).toBe(1);
});

it('calls the chat that hands over by the name a person writes to', async () => {
    const { sessions } = getStorage().getState();
    getStorage().setState({ sessions: { ...sessions, lead: { ...sessions.lead!, metadata: { ...sessions.lead!.metadata!, acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'muse', title: 'Muse Spark' } } } } });
    const screen = await handOver();
    expect(screen.getTextContent()).toContain('Muse Spark');
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
});

it('tells the new lead the summary as the person left it, and draws only what there is', async () => {
    work = workOf({ pieces: [piece('front', 'Front page', 'done'), piece('mail', 'The mail', 'working')] });
    const screen = await handOver(async shown => {
        expect(['goal', 'back', 'todo', 'question'].filter(key => shown.findByTestId(`hand-over:${key}`))).toEqual(['back', 'todo']);
        await shown.pressByTestIdAsync('hand-over:helper:tests');
        await shown.pressByTestIdAsync('hand-over-summary');
        const field = shown.findByTestId('hand-over-message')!;
        expect(field.props.value).toContain('The mail');
        await act(async () => { field.props.onChangeText('Go on with the mail.'); });
    });
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect([...moved.keys()]).toEqual(['page']);
    expect(JSON.stringify(told[0]!.content)).toContain('Go on with the mail.');
    // What was handed over stays on the page, and the new lead can be opened from it.
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-open')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over:back')).not.toBeNull();
});

it('gives the saved job to the new lead first, and lets the rest follow', async () => {
    work = withSavedJob(work);
    await handOver();
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob.mock.calls.map(([input]) => input)).toEqual([{ ownerAccountId: 'account_a', taskId: 'job', expectedVersion: 4, expectedLeadSessionId: 'lead',
        fields: { assignee: { kind: 'session', sessionId: 'next-lead' } } }]);
    expect([...moved.keys()].sort()).toEqual(['page', 'tests']);
});

it('moves selected Runs independently and resolves lost and conflicting replies from their owners', async () => {
    const workflowId = 'cfe93e6d-5e85-4157-a704-67903014e5a0';
    const refusedId = 'cfdcb920-6c8c-4c33-9ef6-4057a6ab3721';
    const nestedId = '52d40ce6-06e1-4f4f-9f2d-cd09b6d32f89';
    const recipients = new Map<string, string>([workflowId, refusedId, nestedId, 'review', 'offline', 'excluded'].map(id => [id, 'lead']));
    const attempts: Array<[string, string]> = [];
    const readWorkflow = (id: string) => createWorkflowRunSummaryFixture({ id, resultRecipientSessionId: recipients.get(id),
        resultOutstanding: true, resultFollowsRun: id === nestedId });
    const readRun = (runId: string) => ({
        runId, callId: runId, sidechainId: runId, intent: 'review', status: 'running', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1,
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        resultRecipientSessionId: recipients.get(runId), resultOutstanding: true,
        resultHostMachineId: runId === 'offline' ? 'shop' : 'studio',
    });
    function handover(runId: string, input: { recipientSessionId: string; expectedRecipientSessionId: string }) {
        attempts.push([runId, input.expectedRecipientSessionId]);
        if (input.expectedRecipientSessionId !== recipients.get(runId)) return { ok: false, errorCode: 'currentness_conflict', error: 'The result recipient changed' };
        recipients.set(runId, input.recipientSessionId);
        return { runId, recipientSessionId: input.recipientSessionId };
    }
    runHost = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
        executionRunList: async () => ({ runs: ['review', 'offline', 'excluded'].map(readRun) }),
        executionRunGet: async (_session, { runId }) => ({ run: readRun(runId) }),
        executionRunAction: async (_session, { runId, actionId, input }) => {
            expect(actionId).toBe(EXECUTION_RUN_HANDOVER_ACTION_ID_V1);
            const result = handover(runId, ExecutionRunHandoverInputSchema.parse(input));
            return 'ok' in result ? result : { ok: true, data: { result } };
        },
        workflowAction: async ({ actionId, input }) => {
            if (actionId === WORKFLOW_RUN_LIST_ACTION_ID_V1) return {
                runs: (WorkflowRunListRequestV1Schema.parse(input).runIds ?? [workflowId, refusedId, nestedId]).map(readWorkflow), metadataByRunId: {},
            };
            if (actionId !== WORKFLOW_RUN_HANDOVER_ACTION_ID_V1) throw new Error(actionId);
            expect(editJob).toHaveBeenCalledOnce();
            const request = WorkflowRunHandoverRequestV1Schema.parse(input);
            if (request.runId === refusedId) {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'run_access_denied', error: 'run_access_denied' });
            }
            const result = handover(request.runId, request);
            expect(result).toHaveProperty('recipientSessionId');
            throw createActionExecuteFailureError({ ok: false, errorCode: 'workflow_outcome_unresolved', error: 'workflow_outcome_unresolved' });
        },
    }), 'account_a');
    const context = { surface: 'ui' as const, serverId: account.home.id, expectedAccountId: 'account_a' };
    const workflows = await runHost.execute(WORKFLOW_RUN_LIST_ACTION_ID_V1, {}, context);
    const runs = await runHost.execute(EXECUTION_RUN_LIST_ACTION_ID_V1, { sessionId: 'lead' }, context);
    expect(workflows).toMatchObject({ ok: true });
    if (!runs.ok) throw new Error(JSON.stringify(runs));
    if (!workflows.ok || !runs.ok) throw new Error('Work reads failed');
    const listed = ExecutionRunListResponseSchema.parse(runs.result).runs;
    const subagents = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: listed });
    const input = {
        sessionId: 'lead', reportSessions: [], agentEntries: deriveAgentActivityEntries({
            headline: null, local: subagents.map(subagent => toLocalAgentActivityEntry({ subagent })),
        }).entries, workflowHeadlineRuns: [], ownTriggerRunIds: new Set<string>(),
        managedRuns: WorkflowRunListResultV1Schema.parse(workflows.result).runs.map(run => ({ run, title: run.id === nestedId ? 'Nested Workflow' : run.id === refusedId ? 'Restricted Workflow' : 'Workflow to give' })),
        describeAgentStatus: () => 'Working', describeProgress: () => '',
        readExecutionRunResult: (entryId: string) => subagents.find(agent => agent.id === entryId)?.runRef,
        runMachines: new Map([['studio', { name: 'Studio', reachability: 'reachable' as const }], ['shop', { name: 'Shop', reachability: 'unreachable' as const }]]),
    };
    const projection = projectWork(input);
    work = withSavedJob(workOf({ workflows: projection.workflows, backgroundRuns: projection.backgroundRuns }));
    const screen = await handOver(async shown => {
        expect(shown.findByTestId(`hand-over:run:${workflowId}`)).not.toBeNull();
        expect(shown.findByTestId(`hand-over:run:${nestedId}`)).toBeNull();
        expect(shown.getTextContent()).toContain('Shop');
        // A Run on a computer that is off can't be chosen, and the page says it stays.
        expect(shown.findByTestId('hand-over:helper:agent:execution_run:offline')?.props.disabled).toBe(true);
        await shown.pressByTestIdAsync('hand-over:helper:agent:execution_run:excluded');
        expect(shown.getTextContent()).toContain('keep answering to');
        // A second device moved the Run while this page was open.
        recipients.set('review', 'someone-else');
    });
    const retry = 'hand-over:agent:execution_run:review:again';
    await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull(), SLOW);
    await vi.waitFor(() => {
        const goods: readonly HandOverGood[] = screen.findAll(node => Array.isArray(node.props.goods))[0]!.props.goods;
        expect(goods).toContainEqual(expect.objectContaining({ key: `run:${workflowId}`, state: 'over' }));
    }, SLOW);
    await vi.waitFor(() => {
        const card = screen.findByTestId(`hand-over:run:${refusedId}`);
        expect(card).not.toBeNull();
        expect(screen.getTextContent()).toContain('You don’t have access to this.');
    }, SLOW);
    expect(screen.findByTestId(`hand-over:run:${refusedId}:again`)).toBeNull();
    expect(recipients.get(refusedId)).toBe('lead');
    expect([...moved.keys()].sort()).toEqual(['page', 'tests']);
    expect(recipients.get('offline')).toBe('lead');
    expect(recipients.get('excluded')).toBe('lead');
    // The new lead is told which Runs it has now.
    expect(JSON.stringify(told[0]!.content)).toContain('Workflow to give');
    await screen.pressByTestIdAsync(retry);
    await vi.waitFor(() => expect(recipients.get('review')).toBe('next-lead'), SLOW);
    expect(attempts).toContainEqual(['review', 'someone-else']);
    expect(attempts.filter(([id]) => id === workflowId)).toHaveLength(1);
});

it('keeps everybody here and sends no note when the saved job is refused, and can be pressed again', async () => {
    work = withSavedJob(work);
    editJob.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'task_lead_changed' } });
    const screen = await handOver();
    const card = `hand-over:job:${buildTaskAddressKeyV1({ ownerAccountId: 'account_a', taskId: 'job' })}`;
    await vi.waitFor(() => expect(screen.findByTestId(card)).not.toBeNull(), SLOW);
    expect(moved.size).toBe(0);
    expect(told).toHaveLength(0);
    await screen.pressByTestIdAsync(`${card}:again`);
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(moved.size).toBe(2);
});

it('says that an open question waits for its computer until the helper has seen the new lead', async () => {
    const { sessions } = work.projection;
    work = workOf({ sessions: sessions.map(item => item.open.kind === 'session' && item.open.sessionId === 'tests' ? { ...item, status: { ...item.status, attentionType: 'decision' as const } } : item) });
    const asks = (handler: string) => act(async () => {
        const kept = getStorage().getState().sessions;
        getStorage().setState({ sessions: { ...kept, tests: createSessionFixture({ id: 'tests', serverId: account.home.id, active: false, manager: { sessionId: 'lead' },
            metadata: { ...kept.tests!.metadata!, machineId: 'studio' }, agentState: { controlledByUser: false, completedRequests: {}, requests: { ask: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1,
                arguments: { questions: [{ question: 'Which paper?' }] }, currentHandler: { kind: 'session', sessionId: handler } } } } }) } });
    });
    const studio = createAnsweredMachineFixture({ id: 'studio', active: false, activeAt: 1 });
    computers = [createPlainMachineRowFixture({ id: 'studio', accountId: 'account_a', machine: studio })];
    getStorage().getState().applyMachines([studio], true, { sourceServerId: account.home.id });
    await asks('lead');
    const screen = await handOver(async shown => { expect(shown.getTextContent()).toContain('Which paper?'); });
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    // The helper isn't this chat's any more; the page still says how its question goes.
    await act(async () => { changeWork(workOf({ sessions: [] })); });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Waiting for the computer'), SLOW);
    await asks('next-lead');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Waiting for the computer'), SLOW);
    expect(screen.getTextContent()).toContain('Which paper?');
});

it('shows an applied saved job and retries only the saved job changed on another device', async () => {
    useRealTaskEdits = true;
    const ownerAccountId = 'account_a';
    const scope = { serverId: account.home.id, accountId: ownerAccountId };
    // These are the person's own chats. The next lead's offline Machine leaves the note at Home.
    const nextLead = createSessionFixture({ id: 'next-lead', serverId: scope.serverId });
    getStorage().setState(state => ({ sessions: { ...state.sessions, [nextLead.id]: nextLead } }));
    await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({ id: 'machine-1', accountId: ownerAccountId,
        machine: { active: false, activeAt: Date.now(), presenceProtocolVersion: 1 } })]);
    const actionContext = { serverId: scope.serverId, expectedAccountId: ownerAccountId,
        surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    for (const [taskId, title] of [['first', 'Gift cards'], ['second', 'Postage']] as const) {
        taskRows.set(taskId, TaskResourceV1Schema.parse({ ownerAccountId, taskId, access: 'owner', encryptionMode: 'plain',
            encryptedDataKey: null, version: 4, content: { t: 'plain', v: {
                id: taskId, title, createdBy: ownerAccountId, done: false, createdAt: 1, updatedAt: 1,
                planOrigin: { sessionId: 'lead', source: { kind: 'message', id: taskId }, digest: 'saved' },
            } } }));
    }
    const execute = createFrontDoorActionExecute();
    const refresh = async () => {
        const response = await execute('tasks.internal.list', {}, actionContext);
        if (!response.ok) throw new Error(JSON.stringify(response));
        const result = InternalTaskListOutputSchema.parse(response.result);
        if (result.status !== 'ok') throw new Error(JSON.stringify(result));
        const linkedRefs = result.todos.map(todo => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: scope.serverId, id: todo.id } }) as const);
        const items = new Map(linkedRefs.map((ref, index) => {
            const todo = result.todos[index]!;
            if (todo.savedLeadSessionId === undefined || todo.version === undefined) throw new Error('Expected the saved Task and its lead');
            return [buildWorkBoardItemKeyV1(ref), { title: todo.title, category: null, linkedSessions: [],
                task: { address: { ownerAccountId, taskId: todo.id },
                    savedTaskHandover: { leadSessionId: todo.savedLeadSessionId, expectedVersion: todo.version } } }] as const;
        }));
        work = { ...work, taskItems: { sessionId: 'lead', scope, links: [],
            items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true } } };
        showWork();
    };
    await refresh();
    const otherDevice = createFrontDoorActionExecute();
    const screen = await handOver(async () => {
        const edit = await otherDevice('tasks.internal.edit', { ownerAccountId, taskId: 'second', expectedVersion: 4,
            fields: { title: 'Revised postage' } }, actionContext);
        expect(edit).toMatchObject({ ok: true, result: { status: 'applied' } });
    });
    await vi.waitFor(() => {
        expect(editOutcomes.at(1)).toMatchObject({ ok: true, result: { status: 'applied' } });
        expect(editOutcomes.at(2)).toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
        expect(taskRows.get('first')).toMatchObject({ version: 5, content: { v: { assignee: { sessionId: 'next-lead' } } } });
        expect(taskRows.get('second')).toMatchObject({ version: 5, content: { v: { title: 'Revised postage' } } });
        expect(taskRows.get('second')?.content).not.toMatchObject({ v: { assignee: { sessionId: 'next-lead' } } });
        const goods: readonly HandOverGood[] = screen.findAll(node => Array.isArray(node.props.goods))[0]!.props.goods;
        expect(goods).toContainEqual(expect.objectContaining({ title: 'Gift cards', state: 'over' }));
        expect(goods).toContainEqual(expect.objectContaining({ title: 'Postage', state: 'failed' }));
    }, SLOW);
    expect(moved.size).toBe(0);
    expect(told).toHaveLength(0);

    await act(refresh);
    taskDetailReads.length = 0;
    const failed = `hand-over:job:${buildTaskAddressKeyV1({ ownerAccountId, taskId: 'second' })}:again`;
    const again = screen.findAll(node => typeof node.type === 'string' && /^hand-over:.*:again$/.test(String(node.props.testID)));
    expect(again.map(node => node.props.testID)).toEqual([failed]);
    expect(screen.findByTestId('hand-over-go')).toBeNull();
    await screen.pressByTestIdAsync(failed);
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(taskDetailReads).not.toContain('first');
    expect(taskRows.get('first')?.version).toBe(5);
    expect(screen.findByTestId(`hand-over:job:${buildTaskAddressKeyV1({ ownerAccountId, taskId: 'first' })}`)).toBeNull();
    expect(taskRows.get('second')).toMatchObject({ version: 6, content: { v: {
        title: 'Revised postage', assignee: { sessionId: 'next-lead' },
    } } });
    expect([...moved.keys()].sort()).toEqual(['page', 'tests']);
});

/** Two saved jobs of this chat, as the page reads them; `led` are those it still leads. */
const twoJobs = [{ id: 'first', title: 'Gift cards' }, { id: 'second', title: 'Postage' }];
const jobCard = (taskId: string) => `hand-over:job:${buildTaskAddressKeyV1({ ownerAccountId: 'account_a', taskId })}`;
const refusesSecond = () => editJob.mockImplementation(async (input: { taskId: string }) => ({ ok: true,
    result: input.taskId === 'second' ? { status: 'refused', reason: 'task_lead_changed' } : { status: 'applied' } }));

it('names no job one by one when all of them go over', async () => {
    work = withSavedJob(work, twoJobs);
    const screen = await handOver();
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(2);
    expect(screen.findByTestId(jobCard('first'))).toBeNull();
    expect(screen.findByTestId(jobCard('second'))).toBeNull();
});

it('goes on without a refused job that another chat leads by now', async () => {
    work = withSavedJob(work, twoJobs);
    refusesSecond();
    const screen = await handOver();
    await vi.waitFor(() => expect(screen.findByTestId(`${jobCard('second')}:again`)).not.toBeNull(), SLOW);
    expect(told).toHaveLength(0);
    await act(async () => { changeWork(withSavedJob(work, [])); });
    await screen.pressByTestIdAsync(`${jobCard('second')}:again`);
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(2);
    expect([...moved.keys()].sort()).toEqual(['page', 'tests']);
    expect(screen.findByTestId(jobCard('second'))).toBeNull();
});

it('keeps the page when a job once picked for a person went to a chat and another one was refused', async () => {
    homeWithJob({ shared: true, jobId: 'first' });
    work = withSavedJob(work, twoJobs);
    refusesSecond();
    const screen = await handOver(undefined, ['next-lead'], async shown => {
        await shown.pressByTestIdAsync('hand-over-person');
        const first = shown.findAllByTestId('hand-over-job-choice').find(node => node.props.title === 'Gift cards');
        await act(async () => { first!.props.onPress(); });
        await vi.waitFor(() => expect(shown.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    });
    await vi.waitFor(() => expect(screen.findByTestId(`${jobCard('second')}:again`)).not.toBeNull(), SLOW);
    await act(async () => { changeWork(withSavedJob(work, twoJobs.slice(1))); });
    expect(screen.findByTestId(jobCard('first'))).not.toBeNull();
    expect(screen.findByTestId(`${jobCard('second')}:again`)).not.toBeNull();
    expect(screen.findByTestId('hand-over-go')).toBeNull();
});

it('doesn’t offer a step of a Workflow: its Work leads nobody', async () => {
    step = true;
    await handOver();
});

it('hands nothing over while the saved Tasks can’t be read, and everything once they are', async () => {
    const unread = (nativeTasksRead: 'loading' | 'failed') => ({ ...work, taskItems: { sessionId: 'lead', scope: { serverId: 'home', accountId: 'account_a' },
        items: { linkedRefs: [], items: new Map(), complete: false, settled: true, nativeTasksRead, refresh: () => { work = withSavedJob(workOf({})); showWork(); } }, links: [] } }) as unknown as SessionWorkSources;
    work = unread('failed');
    await handOver(async screen => {
        expect(screen.findByTestId('hand-over-go')!.props.disabled).toBe(true);
        expect(screen.findByTestId('hand-over:tasks')).not.toBeNull();
        await act(async () => { work = unread('loading'); showWork(); });
        expect(screen.findByTestId('hand-over-go')!.props.disabled).toBe(true);
        await act(async () => { work = unread('failed'); showWork(); });
        await screen.pressByTestIdAsync('hand-over:tasks:again');
        expect(screen.findByTestId('hand-over:tasks')).toBeNull();
    });
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(1);
    expect(moved.size).toBe(2);
});

it('hands a saved job over where no helper is left', async () => {
    work = withSavedJob(workOf({ sessions: [] }));
    await handOver(undefined, ['page', 'tests', 'next-lead']);
    await vi.waitFor(() => expect(told).toHaveLength(1), SLOW);
    expect(editJob).toHaveBeenCalledTimes(1);
    expect(moved.size).toBe(0);
});

it.each([['a helper alone', false], ['a saved job', true]])('keeps one line in the old chat about who leads now, with %s', async (_name, saved) => {
    if (saved) work = withSavedJob(work); else refusals = 1;
    const screen = await handOver();
    await vi.waitFor(() => expect(written).toHaveLength(1), SLOW);
    if (!saved) {
        // One helper did not go over at first: handing it over later is the same hand over.
        const again = screen.findAll(node => typeof node.type === 'string' && /^hand-over:.*:again$/.test(String(node.props.testID)))[0];
        await screen.pressByTestIdAsync(String(again!.props.testID));
        await vi.waitFor(() => expect(moved.size).toBe(2), SLOW);
    }
    await screen.unmount();
    expect(written.map(({ url }) => url)).toEqual(['/v2/sessions/lead/messages']);
    const record = RawRecordSchema.parse(written[0]!.content.v);
    if (record.role !== 'agent' || record.content.type !== 'event' || record.content.data.type !== 'message') throw new Error('Expected a line of the chat');
    expect(record.content.data.message).toContain('leads from now on');
    const reopened = await renderScreen(<TranscriptEventRow event={record.content.data} messageId="line" sessionId="lead" serverId={account.home.id} createdAt={new Date(2026, 0, 2, 14, 32).getTime()} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
    expect(reopened.getTextContent()).toMatch(/leads since .*2:32/);
});

/** The Home's side of the saved job: who may open it, who was asked and what they said. */
function homeWithJob({ shared = false, jobId = 'job', group = false }: { shared?: boolean; jobId?: string; group?: boolean } = {}) {
    work = withSavedJob(work);
    let todo: TodoItemV1 = { id: jobId, title: 'Gift cards', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1, linkedSessions: {}, owner: 'account_a' };
    let piece = group ? createTodoItemV1({ id: 'build', title: 'Build', parentId: jobId }, 1) : undefined;
    if (group) todo.group = true;
    let version = 4;
    let loseEdit = false;
    let failRead = false;
    let loseNext = false;
    let refuseUnshare = false;
    let chooseBeforeSave: (() => void) | undefined;
    const chooseLead = (sessionId: string) => {
        todo = handoverTodoSavedLeadV1(todo, { kind: 'session', sessionId }, false, ++version);
    };
    const change = (input: unknown, by: string) => {
        const updated = changeTodoAskV1(todo, TodoAskChangeV1Schema.parse(input), by, ++version);
        if (updated.ok) todo = updated.todo;
        return updated;
    };
    const calls: unknown[] = [];
    const applied = () => ({ ok: true, result: { status: 'applied', scope: { serverId: account.home.id, accountId: 'account_a' }, todo: { ...todo, savedLeadSessionId: readTodoLeadSessionIdV1(todo) ?? 'lead', version } } });
    /** Who the job is shared with. */
    const open = new Set(shared ? ['sam'] : []);
    const viewers = new Set<string>();
    const homeScope = { serverId: account.home.id, accountId: 'account_a' };
    let pieceVersion = 0;
    const taskRows = () => [
        { key: `todo.${jobId}`, value: todo, version },
        ...(piece ? [{ key: `todo.${piece.id}`, value: piece, version: pieceVersion }] : []),
    ];
    const taskPort: AccountJsonKvCollectionPort = {
        read: async key => taskRows().find(row => row.key === key) ?? { value: null, version: -1 },
        list: async prefix => taskRows().filter(row => row.key.startsWith(prefix)),
        mutate: async ([next]) => {
            if (!piece || !next || next.key !== `todo.${piece.id}` || next.version !== pieceVersion) {
                throw new Error('Expected the current piece mutation');
            }
            piece = TodoItemV1StoredSchema.parse(next.value);
            return { success: true, results: [{ key: next.key, version: ++pieceVersion }] };
        },
    };
    const taskContext = { port: taskPort, requireCurrent() {}, createId: () => 'unused' };
    homeTask = async (action, input) => {
        if (action === 'tasks.internal.read') {
            if (failRead) throw new Error('Home is temporarily unavailable');
            return applied();
        }
        if (action === 'tasks.internal.list' && piece) {
            return { ok: true, result: await executeInternalTaskAction({
                ...taskContext, actionId: action, input, scope: homeScope,
            }) };
        }
        if (action === 'tasks.internal.grants') return { ok: true, result: { status: 'access', ownerAccountId: 'account_a', taskId: jobId, access: 'owner', grants: [...open].map(accountId => ({ principal: { kind: 'account', accountId }, accessLevel: viewers.has(accountId) ? 'view' : 'edit', createdByAccountId: 'account_a', createdAt: 1, display: { name: null } })) } };
        if (action === 'tasks.internal.unshare') {
            const { accountId } = (input as { principal: { accountId: string } }).principal;
            calls.push(['unshare', accountId]);
            if (refuseUnshare) return { ok: true, result: { status: 'failed', reason: 'task_access_failed' } };
            open.delete(accountId);
            return { ok: true, result: { status: 'access', ownerAccountId: 'account_a', taskId: jobId, access: 'owner', grants: [] } };
        }
        if (action !== 'tasks.internal.share') throw new Error(`Unexpected ${action}`);
        const { principal } = input as { principal: { accountId: string } };
        calls.push(['share', principal]);
        open.add(principal.accountId);
        version++;
        return applied();
    };
    editJob.mockImplementation(async (input: { taskId: string; expectedVersion?: number; ask?: unknown; fields?: unknown }) => {
        expect(input.taskId).toBe(jobId);
        calls.push(['edit', input.ask ?? input.fields]);
        if (loseNext) { failRead = true; throw new Error('The answer got lost, and the Home with it'); }
        if (!open.size) return { ok: true, result: { status: 'refused', reason: 'task_share_required' } };
        if (input.ask === 'take_back' && chooseBeforeSave) {
            chooseBeforeSave();
            chooseBeforeSave = undefined;
        }
        if (input.expectedVersion !== version) return { ok: true, result: { status: 'refused', reason: 'task_version_conflict' } };
        const changed = change(input.ask, 'account_a');
        if (!changed.ok) return { ok: true, result: { status: 'refused', reason: changed.reason } };
        if (loseEdit) {
            loseEdit = false;
            throw new Error('Home saved the ask before losing the response');
        }
        return applied();
    });
    pickPerson.mockReset().mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'sam', label: 'Sam' } }) });
    return {
        calls,
        change,
        share: (accountId: string, level: 'edit' | 'view' = 'edit') => { open.add(accountId); if (level === 'view') viewers.add(accountId); },
        failRead: (fail: boolean) => { failRead = fail; },
        refuseUnshare: (refuse: boolean) => { refuseUnshare = refuse; },
        /** The answer to the next edit is lost, and the read after it fails. */
        loseHome: () => { loseNext = true; },
        returns: () => { loseNext = false; failRead = false; },
        loseEdit: () => { loseEdit = true; },
        /** Sam says yes; later Sam lets a chat of their own lead, and this chat's Work no longer has the job. */
        accept: () => { change({ ask: 'sam' }, 'account_a'); change('take', 'sam'); },
        claimPiece: async (accountId: string, sessionId: string) => {
            if (!piece) throw new Error('Expected a piece');
            const result = await executeInternalTaskAction({
                ...taskContext, actionId: 'tasks.internal.transition', scope: { ...homeScope, accountId },
                input: { taskId: piece.id, expectedVersion: pieceVersion, state: 'started', claim: { kind: 'take', takeKey: sessionId } },
                claimant: { sessionId },
            });
            expect(result).toMatchObject({ status: 'applied', todo: { attemptBinding: { sessionId } } });
        },
        readPiece: () => piece,
        lead: chooseLead,
        chooseLeadBeforeTakeBackSave: (sessionId: string) => { chooseBeforeSave = () => chooseLead(sessionId); },
        read: applied,
        canOpen: (accountId: string) => open.has(accountId),
        /** On the Task page `by` makes somebody else responsible, or nobody. */
        passOn: (owner: string | null, by: string) => { todo = updateTodoItemV1(todo, { owner }, ++version, by); },
        notNow: (accessBefore?: 'none') => {
            change({ ask: 'sam', ...(accessBefore ? { accessBefore } : {}) }, 'account_a');
            change('not_now', 'sam');
        },
    };
}
const changeWork = (next: SessionWorkSources) => { work = next; showWork(); };
function SaveElsewhere({ serverId, sources }: { serverId: string; sources: SessionWorkSources }) {
    const { action, line } = useSaveWorkAsTasks({ sessionId: 'lead', serverId, own: true, sources, place: 'pane' });
    return <><Pressable testID="save-elsewhere" onPress={action?.onPress} />{line}</>;
}

function SaveContext({ lifetime, elsewhere, children }: React.PropsWithChildren<{
    lifetime: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>; elsewhere: boolean;
}>) {
    const { serverId } = lifetime.scope;
    const binding = useServerCredentialAccountScopeBinding(serverId);
    const operationBinding = useServerCredentialAccountScopes([serverId]).get(serverId);
    const current = useSessionWorkSources();
    const sources = React.useMemo(() => ({ ...(current ?? work), operationBinding }), [current, operationBinding]);
    return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={binding}>
        <WorkTasksPressProvider>
            <SessionWorkSourcesProvider value={sources}>
                {children}{elsewhere ? <SaveElsewhere serverId={serverId} sources={sources} /> : null}
            </SessionWorkSourcesProvider>
        </WorkTasksPressProvider>
    </ServerCredentialAccountScopeBindingProvider>;
}

async function openPage(save?: 'here' | 'elsewhere') {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account of this chat');
    const screen = await renderScreen(<HandOverPage sessionId="lead" lifetime={lifetime} scopeId={null} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}><Work>
            {save ? <SaveContext lifetime={lifetime} elsewhere={save === 'elsewhere'}>{children}</SaveContext> : children}
        </Work></InjectedAuthProvider>,
    });
    await act(async () => { screen.findByTestId('hand-over')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 704, height: 600 } } }); });
    return screen;
}

it('asks the person without moving anything, shows it again when reopened, and takes it back', async () => {
    const home = homeWithJob({ shared: true });
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBeFalsy(), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([['edit', { ask: 'sam' }]]);
    expect(moved.size).toBe(0);
    expect(told).toHaveLength(0);
    await screen.unmount();

    const again = await openPage();
    await vi.waitFor(() => expect(again.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(again.findByTestId('hand-over-choose')).toBeNull();
    await again.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(again.findByTestId('hand-over-choose')).not.toBeNull(), SLOW);
    expect(home.calls.at(-1)).toEqual(['edit', 'take_back']);
});

it('counts only the single saved job’s parts for a person and all the parts for another chat', async () => {
    homeWithJob({ group: true });
    const scope = { serverId: account.home.id, accountId: 'account_a' };
    const lead = { serverId: scope.serverId, sessionId: 'lead' };
    const task = (taskId: string, title: string, facts: Partial<NonNullable<PluginWorkItemV1['task']>>): PluginWorkItemV1 => ({
        title, category: null, linkedSessions: [lead],
        task: { address: { ownerAccountId: scope.accountId, taskId }, state: 'unstarted', ...facts },
    });
    const job = task('job', 'Gift cards', { group: true, savedTaskHandover: { leadSessionId: 'lead', expectedVersion: 4 } });
    const children = ['Artwork', 'Envelopes', 'Printing', 'Addresses'].map((title, index) =>
        task(`part-${index}`, title, { parent: { itemId: 'job', title: job.title } }));
    const outside = task('postage', 'Weigh the parcels', {
        parent: { itemId: 'other-job', title: 'Postage' }, state: 'started', claim: { sessionId: 'lead' },
    });
    const rows = [job, ...children, outside];
    const linkedRefs = rows.map(row => ({ kind: 'task', pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
        qualifiedId: { serverId: scope.serverId, id: row.task!.address.taskId } }) as const);
    const items = new Map(linkedRefs.map((ref, index) => [buildWorkBoardItemKeyV1(ref), rows[index]!]));
    const taskItems = { sessionId: 'lead', scope, links: [], items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true } };
    const projection = { ...work.projection, ...projectWorkPieces(projectSessionWorkTaskPieces(taskItems), work.projection.sessions) };
    work = { ...work, projection, taskItems: { ...taskItems,
        items: { ...taskItems.items, complete: false, settled: false, nativeTasksRead: 'loading' },
    } };
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over:tasks')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('stayInCharge.stillToDo', { count: 5 }));

    await act(async () => { changeWork({ ...work, taskItems }); });
    expect(screen.findByTestId('hand-over:tasks')).toBeNull();
    expect.soft(screen.getTextContent()).toContain(t('stayInCharge.stillToDo', { count: 4 }));
    expect.soft(screen.getTextContent()).toContain(t('stayInCharge.personGets', { person: 'Sam', count: 4 }));
    await screen.pressByTestIdAsync('hand-over-summary');
    const personMessage = screen.findByTestId('hand-over-message')!.props.value;
    for (const { title } of children) expect(personMessage).toContain(title);
    expect.soft(personMessage).not.toContain(outside.title);

    await screen.pressByTestIdAsync('hand-over-choose');
    const chooser = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as {
        readPage: SessionSelectionPageReader; onSelectSession: (choice: { sessionId: string }) => void;
    };
    const signal = new AbortController().signal;
    const first = await chooser.readPage.read(null, signal);
    await chooser.readPage.read(first.nextCursor, signal);
    await act(async () => { chooser.onSelectSession({ sessionId: 'next-lead' }); });
    expect(screen.getTextContent()).toContain(t('stayInCharge.stillToDo', { count: 5 }));
    expect(screen.findByTestId('hand-over-message')!.props.value).toContain(outside.title);
});

it('says what the person gets before the press, gives it, and only then asks', async () => {
    const home = homeWithJob();
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Helpers, chats and computers stay yours.'), SLOW);
    expect(home.calls).toEqual([]);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([['share', { kind: 'account', accountId: 'sam' }], ['edit', { ask: 'sam', accessBefore: 'none' }]]);
});

it('says that an asked person may not have everything yet, and gives the rest with one press', async () => {
    const home = homeWithJob();
    home.change({ ask: 'sam', accessBefore: 'none' }, 'account_a');
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-retry-share')?.props.disabled).toBeFalsy(), SLOW);
    expect(screen.findByTestId('hand-over-retry-share')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Sam may not be able to open and edit all of it yet.');
    expect(screen.getTextContent()).not.toContain('Sam can open and edit the job');
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
    await screen.pressByTestIdAsync('hand-over-retry-share');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-retry-share')).toBeNull(), SLOW);
    expect(home.calls[0]).toEqual(['share', { kind: 'account', accountId: 'sam' }]);
    expect(screen.getTextContent()).toContain('Sam can open and edit the job');
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
});

it('says "Not now" to whoever asked, and lets them choose again', async () => {
    homeWithJob({ shared: true }).notNow();
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('can’t take it now'), SLOW);
    // Saying no takes nothing away.
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-sharing')).not.toBeNull(), SLOW);
    expect(screen.getTextContent()).toContain('can still open the job');
    expect(screen.findByTestId('hand-over-person')).not.toBeNull();
    expect(screen.findByTestId('hand-over-take-back')).toBeNull();
});

it('takes the access back with the question, and says who still has it until a second press ends it', async () => {
    const home = homeWithJob();
    home.refuseUnshare(true);
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over-take-back');
    // The question is gone although the access couldn't be ended.
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-end-access')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over-choose')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Sam can still open the job.');
    home.refuseUnshare(false);
    await screen.pressByTestIdAsync('hand-over-end-access');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('can still open the job'), SLOW);
    expect(home.calls.slice(2)).toEqual([['edit', 'take_back'], ['unshare', 'sam'], ['unshare', 'sam']]);
});

it('claims nothing after a lost answer, and shows what is true once the job can be read again', async () => {
    const home = homeWithJob({ shared: true });
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    home.loseHome();
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:job:again')).not.toBeNull(), SLOW);
    expect(screen.getTextContent()).not.toContain('wasn’t asked');
    home.returns();
    home.change({ ask: 'sam' }, 'account_a');
    await screen.pressByTestIdAsync('hand-over:job:again');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over:job')).toBeNull();
});

it('ends what a declined question gave with one press', async () => {
    const home = homeWithJob({ shared: true });
    home.notNow('none');
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('can still open the job'), SLOW);
    await screen.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('can still open the job'), SLOW);
    expect(home.calls).toEqual([['edit', 'take_back'], ['unshare', 'sam']]);
    expect(screen.findByTestId('hand-over-choose')).not.toBeNull();
});

it('asks Eve after Sam’s "Not now", and names Sam until Sam’s access is ended', async () => {
    const home = homeWithJob({ shared: true });
    home.notNow('none');
    home.refuseUnshare(true);
    pickPerson.mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'eve', label: 'Eve' } }) });
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-person')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-end-access')).not.toBeNull(), SLOW);
    // Eve has the question; the access that stayed is Sam's.
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Sam can still open the job.');
    expect(screen.getTextContent()).not.toContain('Eve can still open the job.');
    home.refuseUnshare(false);
    await screen.pressByTestIdAsync('hand-over-end-access');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Sam can still open the job.'), SLOW);
    expect(home.calls).toEqual([['share', { kind: 'account', accountId: 'eve' }], ['edit', { ask: 'eve', accessBefore: 'none' }], ['unshare', 'sam'], ['unshare', 'sam']]);
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
});

async function openAfterSamPassedItOn(owner: string | null) {
    const home = homeWithJob();
    pickPerson.mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'eve', label: 'Eve' } }) });
    home.share('sam');
    home.change({ ask: 'sam', accessBefore: 'none' }, 'account_a');
    home.change('take', 'sam');
    home.passOn(owner, 'sam');
    if (owner) home.change('take', owner);
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam can still open the job. Change sharing'), SLOW);
    expect(screen.getTextContent()).not.toContain('Eve can still');
    return { home, screen };
}

it('still names Sam, who took the job and gave it to nobody, before and after Eve is asked', async () => {
    const { home, screen } = await openAfterSamPassedItOn(null);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    // It says so and ends nothing; Eve has her own words on the page.
    expect(screen.getTextContent()).toContain('Sam can still open the job.');
    expect(screen.getTextContent()).not.toContain('Eve can still open the job.');
    expect(home.calls).not.toContainEqual(['unshare', 'sam']);
});

it('still names Sam, who took the job and gave it back to the one who asked', async () => {
    await openAfterSamPassedItOn('account_a');
});

it('names several people who may still edit the job in one line, and nobody who only sees it', async () => {
    const home = homeWithJob();
    pickPerson.mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'eve', label: 'Eve' } }) });
    home.share('sam');
    home.share('bob');
    home.share('ann', 'view');
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam and Bob can still open the job. Change sharing'), SLOW);
    expect(screen.getTextContent()).not.toContain('Ann');
});

it('names both people when replacement loses the reply and the Task cannot be read', async () => {
    const home = homeWithJob({ shared: true });
    home.notNow('none');
    home.loseHome();
    pickPerson.mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'eve', label: 'Eve' } }) });
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Sam can still open the job.');
        expect(screen.getTextContent()).toContain('Eve can still open the job.');
    }, SLOW);
    expect(home.calls).toEqual([['share', { kind: 'account', accountId: 'eve' }], ['edit', { ask: 'eve', accessBefore: 'none' }]]);
    expect(postedNote).not.toHaveBeenCalled();
});

it('asks for saved Tasks before a person is chosen', async () => {
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    expect(screen.findByTestId('hand-over-needs-tasks')).not.toBeNull();
    expect(pickPerson).not.toHaveBeenCalled();
});

it('recovers the chosen Account by id after the Home loses the edit response', async () => {
    const home = homeWithJob({ shared: true });
    home.loseEdit();
    pickPerson.mockReturnValue({ close: () => {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'sam', label: '' } }) });
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([['edit', { ask: 'sam' }]]);
    await vi.waitFor(() => expect(postedNote).toHaveBeenCalledTimes(1), SLOW);
    expect(postedNote).toHaveBeenCalledWith(expect.objectContaining({ localId: expect.any(String),
        content: { v: 1, parts: [{ t: 'text', text: expect.stringContaining('Gift cards') }] } }));
});

it('does not replace a question that arrived from another editor', async () => {
    const home = homeWithJob({ shared: true });
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    home.change({ ask: 'other-recipient' }, 'another-editor');
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:job')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([]);
});

it('retries a failed first read before letting the selected person be asked', async () => {
    const home = homeWithJob({ shared: true });
    home.failRead(true);
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:job:again')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([]);
    home.failRead(false);
    await screen.pressByTestIdAsync('hand-over:job:again');
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
});

it('writes who leads into the old chat only once the person chose a chat, and says so on the page', async () => {
    const home = homeWithJob({ shared: true });
    home.accept();
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('and chooses who leads.'), SLOW);
    expect(written).toHaveLength(0);
    home.lead('sams-chat');
    await act(async () => { changeWork(workOf({})); });
    await vi.waitFor(() => expect(written).toHaveLength(1), SLOW);
    expect(JSON.stringify(written[0]!.content)).toContain('sams-chat');
    expect(screen.getTextContent()).toContain('chose who leads');
    expect(screen.findByTestId('hand-over-take-back')).toBeNull();
});

async function openAcceptedOffer() {
    const home = homeWithJob();
    const before = await openPage();
    await before.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(before.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await before.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(before.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(home.change('take', 'sam')).toMatchObject({ ok: true, todo: { owner: 'sam', ask: { answer: 'taken' } } });
    await before.unmount();
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('and chooses who leads.'), SLOW);
    return { screen, home };
}

it('hides Take it back when Sam’s chat has claimed a piece', async () => {
    const home = homeWithJob({ shared: true, group: true });
    home.accept();
    const before = await openPage();
    await vi.waitFor(() => expect(before.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    await home.claimPiece('sam', 'sams-chat');
    await before.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(before.getTextContent()).toContain('Something else changed these tasks at the same time.'), SLOW);
    await vi.waitFor(() => expect(before.findByTestId('hand-over-take-back')).toBeNull(), SLOW);
    expect(home.calls).toEqual([]);
    await before.unmount();

    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('and chooses who leads.'), SLOW);
    expect(screen.findByTestId('hand-over-take-back')).toBeNull();
    expect(screen.findByTestId('hand-over-old')).not.toBeNull();
});

it('offers Take it back while Nora’s helper keeps its piece', async () => {
    const home = homeWithJob({ shared: true, group: true });
    home.accept();
    await home.claimPiece('account_a', 'noras-helper');

    const screen = await openPage();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-choose')).not.toBeNull(), SLOW);
    expect(home.read().result.todo.ask).toBeUndefined();
    expect(home.readPiece()).toMatchObject({ attemptBinding: { sessionId: 'noras-helper' } });
});

it('takes the job back from the accepted offer before Sam chooses who leads', async () => {
    const { screen, home } = await openAcceptedOffer();
    expect(screen.getTextContent()).toContain('Take it back');
    await screen.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-choose')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over-take-back')).toBeNull();
    expect(screen.getTextContent()).not.toContain('and chooses who leads.');
    expect(home.read().result.todo).toMatchObject({ owner: 'account_a', savedLeadSessionId: 'lead' });
    expect(home.read().result.todo.ask).toBeUndefined();
    expect(home.canOpen('sam')).toBe(false);
});

it.each(['before the press', 'before the save'] as const)('shows the changed job and keeps Sam’s access when Sam chooses a lead %s', async when => {
    const { screen, home } = await openAcceptedOffer();
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
    if (when === 'before the press') home.lead('sams-chat');
    else home.chooseLeadBeforeTakeBackSave('sams-chat');
    await screen.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Something else changed these tasks at the same time.'), SLOW);
    expect(screen.getTextContent()).toContain('chose who leads');
    expect(screen.findByTestId('hand-over-take-back')).toBeNull();
    expect(screen.findByTestId('hand-over-old')).not.toBeNull();
    expect(home.read().result.todo).toMatchObject({ owner: 'sam', savedLeadSessionId: 'sams-chat', ask: { answer: 'taken' } });
    expect(home.canOpen('sam')).toBe(true);
});

it('asks for the chosen job by address when the chat leads two titled jobs', async () => {
    const home = homeWithJob({ shared: true, jobId: 'second' });
    work = withSavedJob(work, [{ id: 'first', title: 'Gift cards' }, { id: 'second', title: 'Memberships' }]);
    work = { ...work, projection: { ...work.projection, pieces: ['first', 'second'].map(id => ({ ...piece(id, `Piece of ${id}`, 'working'), ref: { kind: 'task', ownerAccountId: 'account_a', taskId: id } })) } };
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    expect(screen.getTextContent()).toContain('Gift cards');
    expect(screen.getTextContent()).toContain('Memberships');
    expect(pickPerson).not.toHaveBeenCalled();
    const second = screen.findAllByTestId('hand-over-job-choice').find(node => node.props.title === 'Memberships');
    expect(second).toBeDefined();
    // Choosing the job goes on to who it is, without a second press.
    await act(async () => { second!.props.onPress(); });
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    expect(home.calls).toEqual([['edit', { ask: 'sam' }]]);
    // The message is read by everybody on that job, so the other one isn't in it.
    const note = JSON.stringify(postedNote.mock.calls.at(-1));
    expect(note).toContain('Piece of second');
    expect(note).not.toContain('Piece of first');
});

/** Native Task and grant requests go through the real Action and resource client above. */
function nativeJob(pieceCount = 1) {
    useRealTaskEdits = true;
    const ownerAccountId = 'account_a';
    const address = { ownerAccountId, taskId: 'job' };
    const scope = { serverId: account.home.id, accountId: ownerAccountId };
    const put = (todo: TodoItemV1, version = 4) => taskRows.set(todo.id, TaskResourceV1Schema.parse({
        ownerAccountId, taskId: todo.id, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        version, content: { t: 'plain', v: todo },
    }));
    const saved = (taskId: string) => {
        const row = taskRows.get(taskId);
        if (!row || row.content.t !== 'plain') throw new Error('Expected a saved plain Task');
        return { todo: TodoItemV1StoredSchema.parse(row.content.v), version: row.version };
    };
    put({ ...createTodoItemV1({ id: 'job', title: 'Gift cards', group: true, owner: ownerAccountId }, 1),
        createdBy: ownerAccountId, planOrigin: { sessionId: 'lead', source: { kind: 'message', id: 'plan' }, digest: 'saved' } });
    for (let index = 0; index < pieceCount; index++) {
        const piece = createTodoItemV1({ id: `piece-${index}`, title: `Piece ${index}`, parentId: 'job' }, 1);
        put(index === 0 ? { ...piece, state: 'started' } : piece);
    }
    work = withSavedJob(work);
    pickPerson.mockReturnValue({ close() {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'sam', label: 'Sam' } }) });
    const run = createFrontDoorActionExecute();
    const execute: PersonTaskActions = (action, input) => run(action, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: scope.serverId, expectedAccountId: ownerAccountId,
    });
    const answer = (taskId: string, change: 'take' | 'not_now') => {
        const { todo, version } = saved(taskId);
        const result = changeTodoAskV1(todo, change, 'sam', version + 1);
        if (!result.ok) throw new Error(result.reason);
        put(result.todo, version + 1);
    };
    const share = async (taskId: string, recipient = 'sam') => {
        const result = await execute('tasks.internal.share', { ownerAccountId, taskId, scope, principal: { kind: 'account', accountId: recipient }, accessLevel: 'edit' });
        expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
    };
    const edit = async (taskId: string, recipient: string) => {
        const result = await execute('tasks.internal.edit', { ownerAccountId, taskId, expectedVersion: saved(taskId).version, ask: { ask: recipient } });
        expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
    };
    const read = async () => {
        const task = await readPersonOfferTask(execute, address);
        if (!task) throw new Error('Expected the saved job from the read Action');
        return task;
    };
    return { address, scope, execute, answer, share, edit, read, saved };
}

it.each([false, true])('asks Sam immediately from the real take-back answer after Not now: %s', async declined => {
    const job = nativeJob();
    const change = async (next: { ask: string } | 'take_back', shown?: Awaited<ReturnType<typeof job.read>>) =>
        changePersonTaskOffer({ execute: job.execute, address: job.address, scope: job.scope, lead: 'lead', shown: shown ?? await job.read(), change: next });
    expect(await change({ ask: 'sam' })).toMatchObject({ kind: 'applied' });
    if (declined) job.answer('job', 'not_now');
    const back = await change('take_back');
    expect(back).toMatchObject({ kind: 'applied', task: { state: 'unstarted' } });
    if (back.kind !== 'applied') throw new Error('Expected the actual take-back answer');
    expect(await job.read()).toMatchObject({ state: 'started', version: back.task.version, owner: back.task.owner });
    expect(await change({ ask: 'sam' }, back.task)).toMatchObject({ kind: 'applied', task: { ask: { to: 'sam' } } });

    const nextBack = await change('take_back');
    if (nextBack.kind !== 'applied') throw new Error('Expected the second take-back answer');
    await job.share('job', 'eve');
    await job.edit('job', 'eve');
    expect(await change({ ask: 'sam' }, nextBack.task)).toMatchObject({ kind: 'changed', task: { ask: { to: 'eve' } } });
});

it('retries sharing on a reopened page after Sam takes a partly shared job', async () => {
    const job = nativeJob(14);
    grantWriteFailure = taskId => /^piece-(?:[7-9]|1[0-3])$/.test(taskId);
    taskReadFailure = taskId => taskId === 'job' && taskGrants.get('piece-6')?.has('sam') === true;
    const asking = await openPage();
    await asking.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(asking.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await asking.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(asking.getTextContent()).toContain(t('stayInCharge.personPiecesUnshared', { count: 7 })), SLOW);
    await asking.unmount();

    taskReadFailure = () => false;
    job.answer('job', 'take');
    const before = job.saved('job');
    const screen = await openPage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('stayInCharge.personTook', { person: 'Sam' })), SLOW);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('stayInCharge.personGetsPartly', { person: 'Sam' })), SLOW);
    expect(screen.findByTestId('hand-over-retry-share')).not.toBeNull();
    expect(screen.findByTestId('hand-over-sharing')).toBeNull();

    grantWriteFailure = taskId => taskId === 'piece-13';
    await screen.pressByTestIdAsync('hand-over-retry-share');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('stayInCharge.personPiecesUnshared', { count: 1 })), SLOW);
    expect(screen.getTextContent()).toContain('Piece 13');
    expect(taskGrants.get('piece-12')?.has('sam')).toBe(true);
    expect(taskGrants.get('piece-13')?.has('sam') ?? false).toBe(false);
    expect(job.saved('job')).toEqual(before);

    grantWriteFailure = () => false;
    await screen.pressByTestIdAsync('hand-over-retry-share');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-retry-share')).toBeNull(), SLOW);
    expect(screen.getTextContent()).not.toContain(t('stayInCharge.personGetsPartly', { person: 'Sam' }));
    expect(screen.getTextContent()).not.toContain(t('stayInCharge.personPiecesUnshared', { count: 1 }));
    expect(taskGrants.get('piece-13')?.has('sam')).toBe(true);
    expect(job.saved('job')).toEqual(before);
});

it('offers Change sharing without Retry after removing the person who took the job', async () => {
    const job = nativeJob();
    expect(await changePersonTaskOffer({ execute: job.execute, address: job.address, scope: job.scope, lead: 'lead',
        shown: await job.read(), change: { ask: 'sam' } })).toMatchObject({ kind: 'applied' });
    job.answer('job', 'take');
    const before = job.saved('job');
    expect(await job.execute('tasks.internal.unshare', { ...job.address, scope: job.scope, principal: { kind: 'account', accountId: 'sam' } }))
        .toMatchObject({ ok: true, result: { status: 'access', grants: [] } });
    expect(taskGrants.get('piece-0')?.has('sam')).toBe(false);
    expect(job.saved('job')).toEqual(before);

    const screen = await openPage();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-sharing')).not.toBeNull(), SLOW);
    expect(screen.findByTestId('hand-over-retry-share')).toBeNull();
});

it('shares all fourteen pieces when the Task grant requests succeed', async () => {
    const job = nativeJob(14);
    const shown = await job.read();
    expect(await changePersonTaskOffer({ execute: job.execute, address: job.address, scope: job.scope, lead: 'lead',
        shown, change: { ask: 'sam' } })).toMatchObject({ kind: 'applied' });
    expect([...taskGrants.values()].filter(grants => grants.has('sam'))).toHaveLength(15);
});

it('keeps the saved question visible after losing the final job read with pieces missing', async () => {
    const job = nativeJob(14);
    grantWriteFailure = taskId => taskId.startsWith('piece-') && taskId !== 'piece-0';
    taskReadFailure = taskId => taskId === 'job' && taskGrants.get('piece-0')?.has('sam') === true;
    const screen = await openPage();
    await screen.pressByTestIdAsync('hand-over-person');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')?.props.disabled).toBe(false), SLOW);
    await screen.pressByTestIdAsync('hand-over-ask');
    await vi.waitFor(() => expect(screen.findByTestId('hand-over:job')).not.toBeNull(), SLOW);
    expect(job.saved('job').todo.ask).toMatchObject({ to: 'sam' });
    expect([...taskGrants.keys()].sort()).toEqual(['job', 'piece-0']);
    expect(screen.getTextContent()).toContain(t('stayInCharge.personPiecesUnshared', { count: 13 }));
    expect(screen.getTextContent()).not.toContain(t('stayInCharge.personJobUnread'));
    expect(screen.findByTestId('hand-over-take-back')).not.toBeNull();
});

it('names the part Sam can still open after taking the job question back', async () => {
    const job = nativeJob();
    const start = await job.read();
    expect(await changePersonTaskOffer({ execute: job.execute, address: job.address, scope: job.scope, lead: 'lead',
        shown: start, change: { ask: 'sam' } })).toMatchObject({ kind: 'applied' });
    // The piece has its own question. It stays with the person when the job question is withdrawn.
    await job.edit('piece-0', 'sam');
    job.answer('piece-0', 'take');
    const screen = await openPage();
    const before = await job.read();
    await vi.waitFor(() => expect(screen.findByTestId('hand-over-take-back')).not.toBeNull(), SLOW);
    await screen.pressByTestIdAsync('hand-over-take-back');
    await vi.waitFor(() => expect(job.saved('job').version).toBeGreaterThan(before.version!), SLOW);
    await vi.waitFor(() => expect(taskGrants.get('job')?.has('sam')).toBe(false), SLOW);
    expect(taskGrants.get('piece-0')?.has('sam')).toBe(true);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam can still open part of the job.'), SLOW);
    expect(screen.getTextContent()).not.toContain(t('stayInCharge.personStillOpens', { person: 'Sam' }));
});

it.each(['here', 'elsewhere', 'failed'] as const)('continues to the person picker only after saving from that choice (%s)', async mode => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Account');
    const { scope } = lifetime;
    const rows = new Map<string, { key: string; value: unknown; version: number }>();
    let saveResult: string | undefined;
    const port: AccountJsonKvCollectionPort = {
        read: async key => rows.get(key) ?? { value: null, version: -1 },
        list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
        mutate: async mutations => {
            if (mode === 'failed') throw new Error('The task store did not save');
            const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
            for (const row of results) rows.set(row.key, row);
            return { success: true, results };
        },
    };
    homeTask = async (action, input) => {
        if (action !== 'tasks.internal.create' && action !== 'tasks.internal.list' && action !== 'tasks.internal.read') {
            throw new Error(`Unexpected Task Action ${action}`);
        }
        const result = await executeInternalTaskAction({ actionId: action, input, scope, port, requireCurrent() {}, createId: () => 'unused' });
        if (action === 'tasks.internal.create') saveResult = result.status;
        return { ok: true, result };
    };
    const refresh = async () => {
        const response = await homeTask!('tasks.internal.list', {}) as { result: unknown };
        const list = InternalTaskListOutputSchema.parse(response.result);
        if (list.status !== 'ok') throw new Error('Could not load the saved Work');
        const jobs = list.todos.filter(task => task.savedLeadSessionId === 'lead');
        const linkedRefs = jobs.map(task => ({ kind: 'task', pluginId: 'happier.triage',
            qualifiedId: { serverId: scope.serverId, id: task.id } }) as const);
        const items = new Map(linkedRefs.map((ref, index) => {
            const todo = jobs[index]!;
            if (todo.version === undefined || todo.savedLeadSessionId === undefined) throw new Error('Expected saved Task and lead');
            return [buildWorkBoardItemKeyV1(ref), { title: todo.title, category: null, linkedSessions: [],
                task: { address: { ownerAccountId: scope.accountId, taskId: todo.id },
                    savedTaskHandover: { leadSessionId: todo.savedLeadSessionId, expectedVersion: todo.version } } }] as const;
        }));
        changeWork({ ...work, taskItems: { sessionId: 'lead', scope, links: [],
            items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true, refresh: () => { void refresh(); } } } });
    };
    work = { ...work, agentActivity: { ...work.agentActivity, readSubagentForEntry: () => null } };
    await refresh();
    pickPerson.mockReturnValue({ close() {}, result: Promise.resolve({ kind: 'taskParticipant', choice: { kind: 'person', id: 'sam', label: 'Sam' } }) });
    const screen = await openPage(mode === 'elsewhere' ? 'elsewhere' : 'here');
    if (mode !== 'elsewhere') {
        await screen.pressByTestIdAsync('hand-over-person');
        expect(screen.findByTestId('hand-over-person')?.props.accessibilityState.selected).toBe(true);
    }
    expect(pickPerson).not.toHaveBeenCalled();
    const saveButton = mode === 'elsewhere' ? 'save-elsewhere' : 'hand-over-save-tasks';
    await vi.waitFor(() => expect(screen.findByTestId(saveButton)?.props.onPress).toBeTypeOf('function'), SLOW);
    await screen.pressByTestIdAsync(saveButton);
    await vi.waitFor(() => expect(saveResult, screen.getTextContent()).toBeDefined(), SLOW);
    if (mode === 'failed') {
        expect(rows.size).toBe(0);
        await vi.waitFor(() => expect(screen.findByTestId('work-tasks-save-check')).not.toBeNull(), SLOW);
        expect(pickPerson).not.toHaveBeenCalled();
    } else {
        expect(saveResult).toBe('plan_applied');
        await vi.waitFor(() => expect(work.taskItems?.items.linkedRefs.length).toBe(1), SLOW);
        if (mode === 'here') {
            await vi.waitFor(() => expect(screen.findByTestId('hand-over-ask')).not.toBeNull(), SLOW);
            expect(pickPerson).toHaveBeenCalledOnce();
            expect(screen.findByTestId('hand-over-person')?.props.accessibilityState.selected).toBe(true);
        } else {
            expect(pickPerson).not.toHaveBeenCalled();
        }
    }
});
