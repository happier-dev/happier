import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearPendingNavigationState, usePendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { collectHostText, createSessionFixture, createTestSessionTranscriptSource, makeToolCall, makeToolViewProps, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import type { KvItem } from '@/sync/api/account/apiKv';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// Vitest substitutes Metro's lazy loader. The mounted Action and Task writer run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { ExitPlanToolView } = await import('./ExitPlanToolView');
const { renderToolPermissionFooter } = await import('@/components/tools/shell/permissions/renderToolPermissionFooter');
const { changedPlanAnswer } = await import('@/components/sessions/plans/offeredPlanAnswer');
const { PermissionPromptCard } = await import('@/components/tools/shell/permissions/PermissionPromptCard');
// The card loads its body on demand; load it here so the first render already draws the plan.
await import('@/components/tools/shell/views/ToolInlineBody');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { storage } = await import('@/sync/domains/state/storage');

const tasks = [
    { id: 'prepare', title: 'Prepare the project' },
    { id: 'verify', title: 'Verify the result', blockedBy: ['prepare'], baseFromTaskId: 'prepare' },
];

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { await standardCleanup(); await homes.reset(); clearPendingNavigationState(); });

async function renderPlan(options: { graph?: unknown; offered?: boolean; colleague?: boolean; refused?: boolean; milestones?: readonly unknown[]; watchOut?: readonly string[] } = {}) {
    const serverUrl = 'https://native-plan-tasks.test';
    const serverId = await homes.addHome({ name: 'Plan Tasks', serverUrl, accountId: 'owner', currentAccount: true });
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    const answerKv = async (_input: unknown, { url, init }: { url: string; init?: RequestInit }) => {
        const response = await kv.handleFetch(url, init);
        if (!response) throw new Error('Expected KV route');
        for (const key of rows.keys()) {
            if (key === 'todo.index') continue;
            const path = `/v1/tasks/owner/${encodeURIComponent(key.slice('todo.'.length))}`;
            homes.answer(serverId, `GET ${path}`, { status: 404,
                body: { statusCode: 404, error: 'Not Found', message: `Route GET:${path} not found` } });
        }
        return { status: response.status, body: await response.json() };
    };
    homes.answer(serverId, 'POST /v1/kv/bulk', options.refused ? { status: 503, body: { error: 'unavailable' } } : { select: answerKv });
    homes.answer(serverId, 'GET /v1/kv', { select: answerKv });
    homes.answer(serverId, 'GET /v1/tasks', { body: { tasks: [] } });
    homes.answer(serverId, 'POST /v1/kv', { select: answerKv });
    const readTasks = () => [...rows.values()].filter(row => row.key !== 'todo.index').map(row => ({
        ...TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v), version: row.version,
    }));

    const respondToPermission = vi.fn(async (_params: { reason?: string }) => {});
    const input = { plan: 'Prepare the project, then verify the result.', checks: [{ name: 'Review complete', measure: 'All checks green' }], ...(options.graph === undefined ? {} : { tasks: options.graph }), ...(options.milestones ? { milestones: options.milestones } : {}), ...(options.watchOut ? { watchOut: options.watchOut } : {}) };
    const request = { tool: 'ExitPlanMode', arguments: input, createdAt: 1, turnId: 'original-turn',
        ...(options.offered ? { kind: 'permission' as const, nativeChoices: { requirementId: 'plan-offer', source: 'native-test', choices: [
            { id: 'approve-session', label: 'Approve for session', decision: 'approved_for_session' as const, scope: 'session' as const, response: { approved: true as const } },
            { id: 'approve', label: 'Approve', decision: 'approved' as const, scope: 'once' as const, response: { approved: true as const } },
            { id: 'stop', label: 'Stop', decision: 'abort' as const, scope: 'once' as const, response: { approved: false as const } },
            { id: 'deny', label: 'Keep planning', decision: 'denied' as const, scope: 'once' as const, allowsFeedback: true, response: { approved: false as const } },
        ] } } : {}),
    };
    const navigate = vi.fn();
    const source = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead-session', interaction: { canSendMessages: true, canApprovePermissions: true },
        agentState: { requests: { 'native-plan-request': request } },
        navigate,
        actions: { respondToPermission, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    const session = createSessionFixture({ id: 'lead-session', serverId,
        ...(options.colleague ? { accessLevel: 'edit' as const, canApprovePermissions: true } : {}) });
    storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, summary: { text: 'Move the project', updatedAt: 1 } } }]);
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'running', input,
        id: 'native-tool-call', completedAt: null, permission: { id: 'native-plan-request', status: 'pending', turnId: request.turnId } });
    function Landing() {
        const landing = usePendingNavigationLanding({ serverId, sessionId: source.sessionId });
        return <Text>{landing?.requestId}</Text>;
    }
    const mount = () => renderWithSessionTranscriptSource(<ModalProvider>
        <Landing />
        {options.offered
            // An Agent's own choices are a permission: its card answers it, as for every other tool.
            ? <PermissionPromptCard sessionId={source.sessionId} location={null} metadata={null} canApprovePermissions={true}
                request={{ id: 'native-plan-request', ...request, kind: 'permission' }} />
            : <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId })} />}
    </ModalProvider>, source);
    const screen = await mount();
    function publishReplacement() {
        source.update({ messages: [], reducerState: null, metadata: null, agentState: { requests: {
            'newer-question': { tool: 'AskUserQuestion', arguments: {}, createdAt: 4 },
            'replacement-request': { ...request, createdAt: 3, turnId: 'new-turn' },
            'earlier-request': { ...request, createdAt: 2 },
        } } });
    }
    const reopenStarted = async () => {
        await screen.unmount();
        const started = { ...tool, state: 'completed' as const, completedAt: 2, permission: { ...tool.permission!, status: 'approved' as const } };
        return renderWithSessionTranscriptSource(<ModalProvider>
            <ExitPlanToolView {...makeToolViewProps(started, { sessionId: source.sessionId })} />
        </ModalProvider>, { ...source, kind: 'app' });
    };
    /** The row in the conversation and the card in the composer, each with its own view of the saved Tasks. */
    const startBesideRow = async () => {
        await screen.unmount();
        const place = (waiting: boolean) => <ModalProvider>
            <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId })} />
            {waiting ? <PermissionPromptCard sessionId={source.sessionId} location={null} metadata={null} canApprovePermissions={true}
                request={{ id: 'native-plan-request', ...request, kind: 'permission' }} /> : null}
        </ModalProvider>;
        const both = await renderWithSessionTranscriptSource(place(true), { ...source, kind: 'app' });
        // The row looks for saved Tasks while the plan still waits, and finds none.
        await waitForHomeGovernance(() => expect(both.findByTestId('plan-card-start')).toBeTruthy());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        await both.pressByTestIdAsync('plan-card-start');
        expect(respondToPermission).toHaveBeenCalledTimes(1);
        await act(async () => { source.update({ messages: [], reducerState: null, metadata: null, agentState: { requests: {} } }); });
        // An answered plan leaves the composer; only its row stays.
        await act(async () => { both.update(place(false)); });
        return both;
    };
    return { screen, mount, readTasks, startBesideRow, respondToPermission, serverId, navigate, publishReplacement, reopenStarted };
}

const taskWrites = () => homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv');

it.each([false, true])('writes linked plan Tasks before answering the open plan (offered: %s)', async offered => {
    const { screen, readTasks, respondToPermission, serverId } = await renderPlan({ graph: tasks, offered });
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('plan-card')).toBeTruthy();
        expect(collectHostText(screen.tree)).toContain('Review complete');
    });
    if (offered) {
        await screen.pressByTestIdAsync('plan-card-save');
        expect(respondToPermission).not.toHaveBeenCalled();
        expect(readTasks().every(row => !row.assignee)).toBe(true);
    }
    let approve!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>(resolve => { approve = resolve; }));
    const button = 'plan-card-start';
    let decisions: Promise<void>[] = [];
    await act(async () => {
        const pressStart = screen.findByTestId(button)!.props.onPress;
        decisions = [pressStart(), pressStart()];
    });
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledWith({
        id: 'native-plan-request',
        turnId: 'original-turn',
        requestCreatedAt: 1,
        ...(offered ? { nativeChoice: { requirementId: 'plan-offer', choiceId: 'approve' } } : { approved: true }),
    }));
    const rows = readTasks();
    await act(async () => { approve(); await Promise.all(decisions); });
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(taskWrites()).toHaveLength(2);
    expect(taskWrites()[0]?.serverId).toBe(serverId);
    expect(rows).toHaveLength(3);
    const job = rows.find(row => row.group);
    const prepare = rows.find(row => row.title === tasks[0]!.title);
    const verify = rows.find(row => row.title === tasks[1]!.title);
    expect(job).toMatchObject({ title: 'Move the project' });
    expect(job?.assignee).toBeUndefined();
    expect(prepare).toMatchObject({ parentId: job?.id, attemptBinding: { sessionId: 'lead-session' },
        assignee: { kind: 'session', sessionId: 'lead-session' } });
    expect(verify?.blockedBy).toEqual([prepare?.id]);
    expect(verify?.planWorker).toEqual({ baseFromTaskId: prepare?.id });
    expect(verify?.assignee).toBeUndefined();
    expect(collectHostText(screen.tree)).toContain('session.askRecord.sent');
});

it('sends a revision through the permission and leaves Tasks unsaved', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('exit-plan-request-changes');
    await act(async () => {
        screen.findByTestId('exit-plan-request-changes-input')!.props.onChangeText('Use a smaller change');
    });
    await screen.pressByTestIdAsync('exit-plan-request-changes-send');
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith({
        id: 'native-plan-request', approved: false, reason: 'Use a smaller change',
        turnId: 'original-turn',
        requestCreatedAt: 1,
    });
    expect(taskWrites()).toHaveLength(0);
});

it('submits the edited detail and the full plan for the original request', async () => {
    const graph = [tasks[0]!, { ...tasks[1]!, details: 'Use the current check' }];
    const milestones = [{ title: 'Reviewed change', details: 'Keep this milestone' }];
    const { screen, respondToPermission } = await renderPlan({ graph, milestones, watchOut: ['Existing risk'] });
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => {
        screen.changeTextByTestId('plan-card-edit-step-task-verify-detail', 'Run the focused check');
        screen.changeTextByTestId('plan-card-edit-risk-0', 'Updated risk');
    });
    await screen.pressByTestIdAsync('plan-card-edit-done');

    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        approved: false,
        id: 'native-plan-request',
        turnId: 'original-turn',
        requestCreatedAt: 1,
    }));
    const answer = respondToPermission.mock.calls[0]?.[0].reason ?? '';
    // A real Claude took the bare fields for a failed call and never offered the changed plan.
    expect(answer.slice(0, answer.indexOf('{'))).toContain('ExitPlanMode');
    expect(JSON.parse(answer.slice(answer.indexOf('{')))).toEqual({
        plan: 'Prepare the project, then verify the result.',
        tasks: [graph[0], { ...graph[1], details: 'Run the focused check' }],
        milestones,
        watchOut: ['Updated risk'],
        checks: [{ name: 'Review complete', measure: 'All checks green' }],
    });
    expect(taskWrites()).toHaveLength(0);
});

it('shows the saved Tasks on the conversation row once the plan was started from the card in the composer', async () => {
    const { startBesideRow } = await renderPlan({ graph: tasks, offered: true });
    const screen = await startBesideRow();
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-task-save-open')).toBeTruthy());
    expect(screen.findByTestId('plan-card-start')).toBeNull();
});

it('says Started and keeps the way to the job in sight when the conversation is opened again', async () => {
    const { screen, navigate, reopenStarted } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-start');
    const reopened = await reopenStarted();
    await waitForHomeGovernance(() => expect(reopened.findByTestId('plan-task-save-open')).toBeTruthy());
    const shown = collectHostText(reopened.tree);
    expect(shown).toContain('session.planOutput.tasksSaved');
    expect(shown).not.toContain('session.askRecord.sent');
    expect(shown).not.toContain(tasks[1]!.title);
    // The closed line tells a screen reader that it opens.
    expect(reopened.root.findAll(node => typeof node.type === 'string'
        && (node.props.accessibilityState?.expanded ?? node.props['aria-expanded']) === false)).toHaveLength(1);
    await reopened.pressByTestIdAsync('plan-task-save-open');
    expect(navigate).toHaveBeenCalledTimes(1);
});

it.each([false, true])('shows the newest open plan and keeps the saved Tasks after Start is overtaken (offered: %s)', async offered => {
    const { screen, readTasks, respondToPermission, navigate, publishReplacement } = await renderPlan({ graph: tasks, offered });
    const button = 'plan-card-start';
    let claimAtAnswer: unknown;
    respondToPermission.mockImplementationOnce(async () => {
        claimAtAnswer = readTasks().find(row => row.title === tasks[0]!.title)?.attemptBinding;
        throw Object.assign(new Error('Request ended'), { code: 'permission_request_not_found' });
    });

    await screen.pressByTestIdAsync(button);

    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(claimAtAnswer).toEqual({ sessionId: 'lead-session' });
    expect(taskWrites()).toHaveLength(3);
    const released = readTasks().find(row => row.title === tasks[0]!.title);
    expect(released?.attemptBinding).toBeUndefined();
    expect(released?.assignee).toBeUndefined();
    expect(screen.findByTestId(button)).toBeNull();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.overtaken');
    expect(collectHostText(screen.tree)).toContain('session.planOutput.savedFromEarlier');
    const { mutations } = taskWrites()[0]!.input as { mutations: { key: string; value: string }[] };
    const saved = mutations.filter(row => row.key !== 'todo.index').map(row =>
        TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v))
        .find(row => row.group);
    expect(saved).toBeDefined();
    await screen.pressByTestIdAsync('plan-task-save-open');
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining(saved!.id));
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    await act(async () => { publishReplacement(); });
    await screen.pressByTestIdAsync('plan-card-open-current');
    expect(collectHostText(screen.tree)).toContain('replacement-request');
});

it('asks once: the plan card holds Start, decline and Edit, and no permission row stands beside it', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true });
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain(tasks[0]!.title));
    const shown = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string')
        .map(node => node.props.testID as string);
    expect(shown.filter(id => id.startsWith('permission-footer'))).toEqual([]);
    expect(shown.filter(id => id === 'plan-card-start' || id === 'plan-card-decline')).toHaveLength(2);

    await screen.pressByTestIdAsync('plan-card-edit');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task-verify', 'Verify it twice'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback: expect.stringContaining('Verify it twice') },
    }));
    expect(taskWrites()).toHaveLength(0);
});

it.each([false, true])('leaves the request open after a refused Task save (offered: %s)', async offered => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered, refused: true });
    const button = 'plan-card-start';
    await screen.pressByTestIdAsync(button);
    // The Home didn't answer, so the save may have happened: Start waits until the person checks.
    expect(collectHostText(screen.tree)).toContain('session.planOutput.saveUnsure');
    expect(taskWrites()).toHaveLength(0);
    expect(respondToPermission).not.toHaveBeenCalled();
    const start = screen.findByTestId(button);
    expect(start?.props.disabled).toBe(true);
    expect(screen.findByTestId('plan-task-save-check')).toBeTruthy();
});

it('keeps an offered plan with a malformed Task graph open and says so', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: [{ id: 'verify' }], offered: true });
    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(collectHostText(screen.tree)).toContain('errors.invalidFormat');
});

it.each([
    { name: 'denies an offered choice', graph: tasks, offered: true, button: 'plan-card-decline' },
    { name: 'approves legacy prose', graph: undefined, offered: false, button: 'plan-card-start' },
])('does not write Tasks when the person $name', async ({ graph, offered, button }) => {
    const { screen } = await renderPlan({ graph, offered });
    await screen.pressByTestIdAsync(button);
    expect(collectHostText(screen.tree)).toContain('session.askRecord.sent');
    expect(taskWrites()).toHaveLength(0);
});

// Seen live 12-30: after a reload the stored answer names no person, and a changed plan read "Permission denied" in red.
it.each([
    { name: 'a started plan', status: 'approved', result: undefined, shown: 'session.planOutput.youStarted' },
    { name: 'a changed plan', status: 'denied', result: changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too' }), shown: 'session.planOutput.changed' },
    { name: 'a plan changed earlier', status: 'denied', result: JSON.stringify({ plan: 'Check tablets too' }), shown: 'session.planOutput.changed' },
    { name: 'a declined plan', status: 'denied', result: 'Permission denied', shown: 'approvals.status.rejected' },
] as const)('folds $name to one line that says what became of it, and opens it again', async ({ status, result, shown }) => {
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', input: { plan: 'Check phones' }, result, permission: { id: 'native-plan-request', status } });
    const source = createTestSessionTranscriptSource();
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId })} />
    </ModalProvider>, source);
    expect(collectHostText(screen.tree)).toEqual(['session.planOutput.title', shown, 'tools.fullView.show']);
    await act(async () => { screen.root.findAll(node => node.props.accessibilityState?.expanded === false || node.props['aria-expanded'] === false)[0]!.props.onPress?.(); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.hide');
    expect(screen.root.findAll(node => node.props.markdown === 'Check phones').length).toBeGreaterThan(0);
});

// A real Claude read a bare refusal as "awaiting your approval" and told the person so.
it.each([{ offered: true }, { offered: false }])('tells the Agent that the person decided against its plan, and keeps those words out of the chat (offered choices: $offered)', async ({ offered }) => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered });
    await screen.pressByTestIdAsync('plan-card-decline');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    const { approved, reason, nativeChoice } = respondToPermission.mock.calls[0]![0];
    expect(offered ? nativeChoice?.choiceId : approved).toBe(offered ? 'deny' : false);
    const words = (offered ? nativeChoice?.feedback : reason) ?? '';
    expect(words).toContain('decided against this plan');
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', permission: { id: 'native-plan-request', status: 'denied',
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback: words } } });
    const row = await renderWithSessionTranscriptSource(<>{renderToolPermissionFooter({ tool, toolName: 'ExitPlanMode',
        sessionId: 'lead-session', showPrompt: false, metadata: null, canApprovePermissions: true })}</>, createTestSessionTranscriptSource());
    expect(collectHostText(row.tree)).toEqual([]);
});

it.each([
    { name: 'nothing more for a changed plan', feedback: changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too', tasks }), shown: [] },
    { name: 'nothing more for an earlier changed plan', feedback: JSON.stringify({ plan: 'Check tablets too', tasks }), shown: [] },
    { name: 'a note in plain words', feedback: 'Use a smaller change', shown: ['Use a smaller change'] },
])('shows $name below the answered call', async ({ feedback, shown }) => {
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', permission: { id: 'native-plan-request', status: 'denied',
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback } } });
    const screen = await renderWithSessionTranscriptSource(<>{renderToolPermissionFooter({ tool, toolName: 'ExitPlanMode',
        sessionId: 'lead-session', showPrompt: false, metadata: null, canApprovePermissions: true })}</>, createTestSessionTranscriptSource());
    expect(collectHostText(screen.tree)).toEqual(shown);
});

it('starts the plan in somebody else’s Session and leaves the Tasks not started in the list of the person who pressed', async () => {
    const { screen, readTasks, respondToPermission } = await renderPlan({ graph: tasks, colleague: true });
    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(respondToPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 'native-plan-request', approved: true }));
    // That Session's agent can neither read nor finish them, so it must not hold them either.
    const saved = readTasks().filter(row => !row.group);
    expect(saved.map(row => row.title).sort()).toEqual(tasks.map(task => task.title).sort());
    for (const row of saved) {
        expect(row.assignee).toBeUndefined();
        expect(row.attemptBinding).toBeUndefined();
        expect(row.state ?? 'unstarted').toBe('unstarted');
    }
});

it('keeps the winning approval’s Task when the device that first took it loses', async () => {
    const { screen, mount, readTasks, respondToPermission } = await renderPlan({ graph: tasks });
    const otherDevice = await mount();
    let lose!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        lose = () => reject(Object.assign(new Error('Already answered'), {
            code: 'permission_request_not_found', details: { decision: 'approved' },
        }));
    }));
    let first!: Promise<void>;
    await act(async () => { first = screen.findByTestId('plan-card-start')!.props.onPress(); });
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledTimes(1));
    await otherDevice.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).toHaveBeenCalledTimes(2);
    await act(async () => { lose(); await first; });
    expect(readTasks().find(row => row.title === tasks[0]!.title)?.attemptBinding).toEqual({ sessionId: 'lead-session' });
    expect(taskWrites()).toHaveLength(2);
});

it('leaves the plan waiting when another Session already took its ready Task', async () => {
    const { screen, readTasks, respondToPermission, serverId } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-save');
    const task = readTasks().find(row => row.title === tasks[0]!.title)!;
    const execute = createFrontDoorActionExecute();
    const taken = await execute.confirmed('tasks.internal.transition', {
        taskId: task.id, expectedVersion: task.version, state: 'started',
        claim: { kind: 'take', attemptBinding: { sessionId: 'other-session' }, takeKey: 'other-start' },
    }, { surface: 'ui', serverId });
    expect(taken).toMatchObject({ ok: true, result: { status: 'applied' } });

    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.taskTaken');
    expect(readTasks().find(row => row.id === task.id)?.attemptBinding).toEqual({ sessionId: 'other-session' });
});
