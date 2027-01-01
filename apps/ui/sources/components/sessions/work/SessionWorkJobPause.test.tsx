import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readTodoReadinessGraphV1 } from '@happier-dev/protocol/todos/todoReadinessGraphV1';
import { TodoItemV1Schema, type TodoItemV1, type TodoReadinessV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { applyTodoWorkSpendingLimitV1 } from '@happier-dev/protocol/todos/todoWorkSpendingV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The calls that leave for the Home.
const execute = vi.hoisted(() => vi.fn());
const line = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: line }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => execute }));
installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } = await import('@/components/appShell/panes/paneHeaderSlot');
const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
const { SessionWorkSourcesProvider, useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
const { SessionWorkView } = await import('./SessionWorkView');
const { SessionWorkMapDetailsView } = await import('./SessionWorkMapDetailsView');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ensureSessionDraftRepositoryHydrated, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

type Hold = Readonly<{ at: number; by: object; reason?: string }>;
/** The saved job as the Home keeps it. */
let hold: Hold | null;
let done: boolean;
let changed: () => void = () => {};
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;
const MENU = 'session-work-more.work.pauseNew';

beforeEach(async () => {
    hold = null;
    done = false;
    line.mockReset().mockResolvedValue(undefined);
    execute.mockReset().mockImplementation(async (action: string, input: { localId?: string; fields?: { hold: { reason?: string } | null } }) => {
        if (action === 'session.message.send') return { ok: true, result: { status: 'accepted', localId: input.localId } };
        if (action !== 'tasks.internal.edit' || !input.fields) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
        const clearedHold = input.fields.hold === null ? hold : null;
        hold = input.fields.hold && { at: 1, by: { kind: 'person', accountId: 'nora' }, ...input.fields.hold };
        changed();
        return { ok: true, result: { status: 'applied', todo: { savedLeadSessionId: 'lead' }, ...(clearedHold ? { clearedHold } : {}) } };
    });
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://work-job-pause.test', serverIdentityId: 'srv_work_job_pause', accountId: 'nora',
        request: async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return Response.json({}, { status: 404 });
        },
    });
    initial = storage.getState();
    await ensureSessionDraftRepositoryHydrated(getActiveServerAccountScope()!);
    const { serverId } = connection;
    const at = Date.now();
    storage.setState({ sessionListRowsByServerId: {}, sessions: {
        lead: createSessionFixture({ id: 'lead', serverId }),
        page: createSessionFixture({ id: 'page', serverId, manager: { sessionId: 'lead' }, active: true, activeAt: at, presence: 'online',
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: at }),
    } });
});
afterEach(async () => {
    await standardCleanup();
    storage.setState(initial, true);
    resetSessionDraftRepositoryForTests();
    await connection.dispose();
});

type SavedPauseFacts = Pick<TodoItemV1, 'hold' | 'workSpendingLimitReachedAt'> & { readiness: TodoReadinessV1 };
type PaneOptions = Readonly<{ saved: boolean; ledBy: string; wide?: boolean; savedPause?: SavedPauseFacts }>;

function Pane(props: PaneOptions) {
    const { serverId } = connection;
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    changed = again;
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const ref = { kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId, id: 'job' } } as const;
    const task = { address: { ownerAccountId: 'nora', taskId: 'job' }, group: true, savedTaskHandover: { leadSessionId: props.ledBy, expectedVersion: 2 },
        readiness: done ? { ready: false, reason: 'task_terminal' }
            : hold ? { ready: false, reason: 'on_hold', taskId: 'job', hold } : { ready: false, reason: 'task_group' }, ...props.savedPause };
    const taskItems = { sessionId: 'lead', scope: { serverId, accountId: 'nora' }, items: { linkedRefs: [ref], complete: true,
        items: new Map([[buildWorkBoardItemKeyV1(ref), { title: 'Gift cards', task }]]) } } as unknown as typeof sources.taskItems;
    return <SessionWorkSourcesProvider value={props.saved ? { ...sources, taskItems } : sources}>
        <AppPaneProvider><PaneHeaderSlotProvider>
            <Menu />
            <PaneHeaderSlotScope slotKey="work">
                {props.wide ? <SessionWorkMapDetailsView sessionId="lead" serverId={serverId} scopeId={createSessionPaneScopeId('lead', serverId)} />
                    : <SessionWorkView sessionId="lead" serverId={serverId} scopeId={createSessionPaneScopeId('lead', serverId)} />}
            </PaneHeaderSlotScope>
        </PaneHeaderSlotProvider></AppPaneProvider>
    </SessionWorkSourcesProvider>;
}
/** The menu "…" of the pane's head, as the pane publishes it. */
let menu: readonly { inlineTestID?: string; title: string; onPress?: () => void }[] = [];
function Menu() {
    menu = usePublishedPaneHeaderContent('work')?.menuActions ?? [];
    return null;
}
const entry = () => menu.find(({ inlineTestID }) => inlineTestID === MENU);
const press = () => act(async () => { entry()!.onPress!(); });
const open = ({ saved = true, ledBy = 'lead', wide = false, savedPause }: Partial<PaneOptions> = {}) =>
    renderScreen(<Pane saved={saved} ledBy={ledBy} wide={wide} savedPause={savedPause} />, {
    wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
const edits = () => execute.mock.calls.filter(([action]) => action === 'tasks.internal.edit').map(([, input]) => input);
const edit = (hold: unknown) => ({ ownerAccountId: 'nora', taskId: 'job', fields: { hold } });
const PAUSED = 'session-work-paused:job';

it('pauses new work of the saved job from the menu, says so in the pane, and allows it again after a reload', async () => {
    const screen = await open();
    expect(entry()?.title).toBe('stayInCharge.pauseNew');
    expect(screen.findByTestId(PAUSED)).toBeNull();
    await press();
    expect(edits()).toEqual([edit({})]);
    expect(entry()?.title).toBe('stayInCharge.allowNew');
    expect(screen.getTextContent()).toContain('stayInCharge.newPaused');
    const reason = () => screen.findHostByTestId('session-work-pause-reason:job')!;
    await act(async () => { reason().props.onChangeText('Until Sam has read it'); });
    await act(async () => { reason().props.onBlur?.({ nativeEvent: {} }); });
    expect(hold).toMatchObject({ reason: 'Until Sam has read it' });
    await screen.unmount();

    const again = await open();
    expect(entry()?.title).toBe('stayInCharge.allowNew');
    expect(again.findHostByTestId('session-work-pause-reason:job')!.props.value).toBe('Until Sam has read it');
    await again.pressByTestIdAsync('session-work-allow:job');
    expect(hold).toBeNull();
    expect(again.findByTestId(PAUSED)).toBeNull();
    expect(entry()?.title).toBe('stayInCharge.pauseNew');
    expect(line.mock.calls.map(([{ sessionId, data }]) => [sessionId, data.sessionWorkEventV1.kind, data.sessionWorkEventV1.helpers]))
        .toEqual([['lead', 'paused', [{ name: 'Gift cards' }]]]);
    expect(execute.mock.calls.filter(([action]) => action === 'session.message.send').map(([, input]) => input))
        .toEqual([expect.objectContaining({ sessionId: 'lead', reply: 'none', localId: expect.any(String) })]);
});

it('shows a saved spending-limit pause without asking for a reason', async () => {
    const scope = { serverId: connection.serverId, accountId: 'nora' };
    const todo = TodoItemV1Schema.parse({ id: 'job', title: 'Gift cards', group: true, done: false, createdAt: 1, updatedAt: 1,
        workSpendingLimit: { basis: 'tokens', unit: 'total_tokens', amount: '10', period: { kind: 'job' }, response: 'pause' } });
    const applied = await applyTodoWorkSpendingLimitV1({
        scope, job: { todo, version: 1 }, intent: 'observe',
        port: { check: async () => ({ status: 'reached', response: 'pause', amount: 10, bound: 'exact' }), notice: async () => {} },
        membership: async () => ({ rows: [{ ownerAccountId: scope.accountId, todo }], unavailable: [] }),
        save: async next => ({ saved: true, job: { todo: next, version: 2 } }),
        requireCurrent: () => {},
    });
    if (applied.status !== 'changed') throw new Error('Expected a saved spending hold');
    const row = { ownerAccountId: scope.accountId, todo: applied.job.todo };
    const graph = await readTodoReadinessGraphV1([row], { rows: [row], unavailable: [] }, scope.accountId);
    const savedPause = { readiness: graph.readiness(row), hold: row.todo.hold, workSpendingLimitReachedAt: row.todo.workSpendingLimitReachedAt };
    const pane = await open({ savedPause });
    expect(pane.findByTestId(PAUSED)).not.toBeNull();
    expect(pane.getTextContent()).toContain('stayInCharge.limitPaused');
    expect(pane.findHostByTestId('session-work-pause-reason:job')).toBeNull();
    expect(pane.findHostByTestId('session-work-allow:job')).not.toBeNull();
    await pane.unmount();

    const page = await open({ savedPause, wide: true });
    await act(async () => { page.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 0 } } }); });
    expect(page.getTextContent()).toContain('stayInCharge.limitPaused');
    expect(page.findHostByTestId('session-work-pause-reason:job')).toBeNull();
});

it.each([
    ['a refusal', () => Promise.resolve({ ok: true, result: { status: 'refused', reason: 'task_version_conflict' } }), 'session.planOutput.saveConflict'],
    ['an answer that never came', () => Promise.reject(new TypeError('Failed to fetch')), 'errors.operationFailed'],
])('says %s and still offers the pause', async (_name, answer, words) => {
    execute.mockImplementation(answer);
    const screen = await open();
    await press();
    expect(screen.getTextContent()).toContain(words);
    expect(screen.getTextContent()).not.toContain('stayInCharge.newPaused');
    expect(entry()?.title).toBe('stayInCharge.pauseNew');
    expect(line).not.toHaveBeenCalled();
});

it('offers it only for a saved job that this chat leads and that still has work', async () => {
    const screen = await open({ saved: false });
    expect(entry()).toBeUndefined();
    await screen.update(<Pane saved ledBy="somebody" />);
    expect(entry()).toBeUndefined();
    await screen.update(<Pane saved ledBy="lead" />);
    expect(entry()).toBeDefined();
    done = true;
    await act(async () => { changed(); });
    expect(entry()).toBeUndefined();
});

it('offers the pause over the whole page, says there that it holds, and why it was refused', async () => {
    const screen = await open({ wide: true });
    await act(async () => { screen.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 0 } } }); });
    const choose = async () => {
        await screen.pressByTestIdAsync('session-work-wide-more');
        const sent = edits().length;
        await screen.pressByTestIdAsync('work.pauseNew');
        // The menu closes first; the choice runs after that.
        await vi.waitFor(() => expect(edits()).toHaveLength(sent + 1));
    };
    expect(screen.getTextContent()).not.toContain('stepIn.newPaused');
    await choose();
    expect(edits()).toEqual([edit({})]);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('stepIn.newPaused'));
    execute.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'task_version_conflict' } });
    await choose();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.planOutput.saveConflict'));
    await choose();
    expect(hold).toBeNull();
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('stepIn.newPaused'));
    // As in the pane's menu: saving comes first, and stays without a saved job.
    await screen.pressByTestIdAsync('session-work-wide-more');
    const words = screen.getTextContent();
    expect(words.indexOf('session.planOutput.saveWorkAsTasks')).toBeGreaterThan(-1);
    expect(words.indexOf('stayInCharge.pauseNew')).toBeGreaterThan(words.indexOf('session.planOutput.saveWorkAsTasks'));
    await screen.update(<Pane saved={false} ledBy="lead" wide />);
    expect(screen.findByTestId('work.pauseNew')).toBeNull();
    expect(screen.findByTestId('work.saveAsTasks')).not.toBeNull();
});
