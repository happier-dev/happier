import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The calls that leave for the Home.
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => Object.assign(execute, { confirmed: execute }) }));
installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
const { SessionWorkSourcesProvider, useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
const { projectSessionWorkTaskPiece } = await import('./sessionWorkTaskItems');
const { projectWorkPieces, readWorkPieceKey } = await import('./workPieces');
const { WorkSelectionProvider, useWorkSelection } = await import('./workSelection');
const { WorkSelectionBar } = await import('./WorkSelectionBar');
const { WorkStopsProvider } = await import('./workStops');
const { readWorkSessionKey } = await import('./workProjection');
const { SessionWorkMapDetailsView, createSessionWorkMapDetailsTab } = await import('./SessionWorkMapDetailsView');
const { SessionWorkView } = await import('./SessionWorkView');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { PaneMainColumnContext } = await import('@/components/appShell/panes/mainColumn/usePaneMainColumn');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');

import type { WorkItem } from './workProjection';

type Task = { state: string; version: number; returnToAccept?: number; claim?: { sessionId: string } };
/** The Tasks as the Home keeps them. A pane reads them again after `changed`. */
let tasks: Record<string, Task>;
let changed: () => void = () => {};
/** How the Home answers a start of a new agent. */
let starts: ((action: string, input: unknown) => unknown) | undefined;
/** The person's order of open Tasks. */
let order: string[];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;

beforeEach(async () => {
    starts = undefined;
    order = ['Table', 'Cart', 'Form', 'Pages'];
    tasks = {
        Cart: { state: 'ready_for_review', version: 4, returnToAccept: 4 }, Menu: { state: 'ready_for_review', version: 7, returnToAccept: 6 },
        Form: { state: 'unstarted', version: 2 }, Table: { state: 'started', version: 3, claim: { sessionId: 'page' } },
        Search: { state: 'started', version: 5, claim: { sessionId: 'search' } },
    };
    // The Home answers at the version the person saw, and refuses any other.
    execute.mockReset().mockImplementation(async (action: string, input: { taskId: string; expectedVersion: number; state?: string; claim?: { kind: string } }) => {
        if (action === 'tasks.internal.reorder') {
            const { sourceId } = input as unknown as { sourceId: string };
            if (!order.includes(sourceId)) return { ok: true, result: { status: 'refused', reason: 'todo_reorder_stale' } };
            order = [sourceId, ...order.filter(id => id !== sourceId)];
            return { ok: true, result: { status: 'applied' } };
        }
        const other = starts?.(action, input);
        if (other) return other;
        if (action !== 'tasks.internal.transition') return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
        const task = tasks[input.taskId]!;
        if (task.version !== input.expectedVersion) return { ok: true, result: { status: 'refused', reason: 'task_version_conflict' } };
        const { returnToAccept: _asked, ...rest } = task;
        const next = input.claim?.kind === 'accept' ? { ...rest, state: 'completed', version: task.version + 1 } : { ...task, state: input.state!, version: task.version + 1 };
        tasks[input.taskId] = next;
        const { serverId } = connection;
        return { ok: true, result: { status: 'applied', scope: { serverId, accountId: 'nora' }, todo: {
            id: input.taskId, title: input.taskId, state: next.state, done: next.state === 'completed' || next.state === 'canceled', createdAt: 1, updatedAt: 2, version: next.version } } };
    });
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://work-piece-verbs.test', serverIdentityId: 'srv_work_piece_verbs', accountId: 'nora',
        request: async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return Response.json({}, { status: 404 });
        },
    });
    initial = storage.getState();
    const mac = createMachineFixture({ id: 'mac', active: true, activeAt: Date.now() });
    storage.setState({ sessionListRowsByServerId: {}, sessions: { lead: createSessionFixture({ id: 'lead', serverId: connection.serverId,
        metadata: { machineId: 'mac', path: '/work/shop', host: 'mac' } }) },
        machines: { mac }, machineListByServerId: { [connection.serverId]: [mac] } });
});
afterEach(async () => {
    await standardCleanup();
    storage.setState(initial, true);
    await connection.dispose();
});

const keyOf = (taskId: string) => readWorkPieceKey({ kind: 'task', ownerAccountId: 'nora', taskId });
let choose: (titles: readonly string[]) => void = () => {};
function Chooser() {
    const { select } = useWorkSelection();
    choose = titles => select(titles.map(keyOf));
    return null;
}
/** The Tasks as this pane holds them, and as pieces of the lead's work. */
function readTasks(sources: ReturnType<typeof useSessionWorkSourcesOwner>) {
    const { serverId } = connection;
    const facts = Object.entries(tasks).map(([taskId, task]) => ({ title: taskId, task: { address: { ownerAccountId: 'nora', taskId }, ...task, ...(task.state === 'unstarted' ? { readiness: { ready: true } } : {}) } }));
    const taskItems = { sessionId: 'lead', scope: { serverId, accountId: 'nora' }, items: { linkedRefs: [], complete: true,
        items: new Map(facts.map(item => [buildWorkBoardItemKeyV1({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId, id: item.title } }), item])) } } as unknown as typeof sources.taskItems;
    return { taskItems, read: projectWorkPieces(facts.map(({ title, task }) =>
        projectSessionWorkTaskPiece({ ...task, title } as unknown as Parameters<typeof projectSessionWorkTaskPiece>[0], 'lead', 'nora')), []) };
}
function Pane() {
    const { serverId } = connection;
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    changed = again;
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const { taskItems, read } = readTasks(sources);
    const pieces = read.pieces.map(piece => piece.title === 'Search' && tasks.Search!.state === 'started' ? { ...piece, group: 'failed' as const }
        : piece.title === 'Table' ? { ...piece, group: 'working' as const, workerKeys: [readWorkSessionKey('page')] } : piece);
    const key = readWorkSessionKey('page');
    const rows = new Map([[key, { kind: 'session', key, title: 'Page', agentId: 'claude', status: { bucket: 'working', state: 'working' }, open: { kind: 'session', sessionId: 'page' },
        stopAddress: { leadSessionId: 'lead', target: { kind: 'session', key, sessionId: 'page', serverId, expectedAccountId: 'nora' } } } as unknown as WorkItem]]);
    return <SessionWorkSourcesProvider value={{ ...sources, taskItems }}>
        <WorkSelectionProvider rowKeys={new Set(pieces.map(({ key }) => key))}>
            <WorkStopsProvider sessionId="lead" binding={sources.operationBinding} rows={rows}>
                <Chooser /><WorkSelectionBar groups={{ needsYou: [], working: [...rows.values()], recent: [], archived: [] }} pieces={pieces} />
            </WorkStopsProvider>
        </WorkSelectionProvider>
    </SessionWorkSourcesProvider>;
}
const open = () => renderScreen(<Pane />, {
    wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
const pick = (...titles: readonly string[]) => act(async () => { choose(titles); });
const sent = () => execute.mock.calls.map(([, { taskId, expectedVersion, state, claim }]) => [taskId, expectedVersion, state ?? claim]);
const TRAY = 'work-piece-outcome';

it('accepts those that came back, says who did not make it, and tries only that one again as it stands now', async () => {
    const screen = await open();
    await pick('Cart', 'Menu', 'Form');
    // Menu came back once more while the bar still showed the earlier result.
    tasks.Menu = { ...tasks.Menu!, version: 9, returnToAccept: 9 };
    await screen.pressByTestIdAsync('work-selection-accept');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(TRAY)).not.toBeNull(), { timeout: 30_000 }); });
    expect(sent()).toEqual([['Cart', 4, { kind: 'accept', returnVersion: 4 }], ['Menu', 7, { kind: 'accept', returnVersion: 6 }]]);
    expect(screen.findByTestId('work-selection-bar')).toBeNull();
    const said = screen.getTextContent();
    for (const words of ['stepIn.pieces.countAccepted', 'stepIn.pieces.countNot', 'stepIn.pieces.countSkipped', 'Menu: stepIn.pieces.changed']) expect(said).toContain(words);

    await act(async () => { changed(); });
    execute.mockClear();
    await screen.pressByTestIdAsync(`${TRAY}-retry`);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${TRAY}-retry`)).toBeNull(), { timeout: 30_000 }); });
    expect(sent()).toEqual([['Menu', 9, { kind: 'accept', returnVersion: 9 }]]);
    expect(tasks.Menu.state).toBe('completed');
    await screen.pressByTestIdAsync(`${TRAY}-each`);
    const list = screen.getTextContent(screen.findHostByTestId(`${TRAY}-list`)!);
    for (const title of ['Cart', 'Menu', 'Form']) expect(list).toContain(title);
    await screen.pressByTestIdAsync(`${TRAY}-close`);
    expect(screen.findByTestId(TRAY)).toBeNull();
});

it('leaves out what waits, came back or failed, and one Undo brings each back, with nobody on what failed', async () => {
    const screen = await open();
    // Somebody works on this one: it is stopped, not left out.
    await pick('Table');
    expect(screen.findByTestId('work-selection-leave')).toBeNull();
    await pick('Cart', 'Form', 'Search');
    await screen.pressByTestIdAsync('work-selection-leave');
    expect(['Cart', 'Form', 'Search'].map(title => tasks[title]!.state)).toEqual(['canceled', 'canceled', 'canceled']);
    expect(screen.getTextContent()).toContain('stepIn.pieces.stays');
    // Somebody changes one of them before Undo: that one stays as they left it.
    tasks.Form = { ...tasks.Form!, version: 8 };
    await screen.pressByTestIdAsync(`${TRAY}-undo`);
    const said = screen.getTextContent();
    for (const words of ['stepIn.pieces.countBack', 'stepIn.pieces.countNot', 'Form: stepIn.pieces.changed', 'stepIn.pieces.nobody']) expect(said).toContain(words);
    expect(screen.findByTestId(`${TRAY}-undo`)).toBeNull();
    expect(['Cart', 'Form', 'Search'].map(title => tasks[title]!.state)).toEqual(['ready_for_review', 'canceled', 'unstarted']);
    // What stayed out can still be taken back, from here or by choosing it later.
    await act(async () => { changed(); });
    await screen.pressByTestIdAsync(`${TRAY}-retry`);
    expect(tasks.Form!.state).toBe('unstarted');
});

it('puts what can start before everything else, in the order it stands in here, and says which one was gone', async () => {
    tasks = { ...tasks, Pages: { state: 'unstarted', version: 1 }, Gone: { state: 'unstarted', version: 1 } };
    const screen = await open();
    await pick('Cart');
    expect(screen.findByTestId('work-selection-next')).toBeNull();
    await pick('Cart', 'Form', 'Pages', 'Gone');
    await screen.pressByTestIdAsync('work-selection-next');
    expect(order).toEqual(['Form', 'Pages', 'Table', 'Cart']);
    const said = screen.getTextContent();
    for (const words of ['stepIn.pieces.countNext', 'stepIn.pieces.countNot', 'stepIn.pieces.countSkipped', 'Gone: stepIn.pieces.changed', 'stepIn.pieces.firstInLine']) expect(said).toContain(words);
});

it('gives chosen pieces to a new agent, asks a lost start for the same start again, and stops who worked on one', async () => {
    const asked: { taskId: string; input: Record<string, any> }[] = [];
    const lists: unknown[] = [];
    starts = (action, value) => {
        const { serverId } = connection;
        if (action === 'tasks.internal.list') {
            lists.push(value);
            return { ok: true, result: { status: 'ok', scope: { serverId, accountId: 'nora' }, undoneOrder: [], completedOrder: [], labelCatalog: [], todos: Object.entries(tasks).map(([id, { state, version }]) => ({
                id, title: id, state, version, done: false, createdAt: 1, updatedAt: 1,
                readiness: id === 'Pages' ? { ready: false, reason: 'on_hold', taskId: 'Pages', hold: { at: 1, by: { kind: 'person', accountId: 'nora' } } } : { ready: true } })) } };
        }
        if (action !== 'action.invoke') return undefined;
        const { input } = value as { input: Record<string, any> };
        const taskId = input.display.title as string;
        const again = asked.some(ask => ask.taskId === taskId);
        asked.push({ taskId, input });
        // Search did start, but its answer got lost. Form changed while the bar was open.
        if (taskId === 'Search' && !again) throw new Error('lost');
        if (taskId === 'Form' && input.take.expectedVersion !== tasks.Form!.version) return { ok: true, result: { v: 1, type: 'linkPending', sessionId: 'new-Form', disposition: 'created', takeRefusal: 'task_version_conflict' } };
        return { ok: true, result: { v: 1, type: 'linked', sessionId: `new-${taskId}`, disposition: 'created', delivery: 'accepted' } };
    };
    tasks = { ...tasks, Pages: { state: 'unstarted', version: 1 } };
    const screen = await open();
    await pick('Cart', 'Form', 'Search', 'Table', 'Pages');
    tasks.Form = { ...tasks.Form!, version: 6 };
    await screen.pressByTestIdAsync('work-selection-give');
    const codex = () => screen.root.findAll(node => typeof node.type === 'string' && /^work-give-to:[^:]+:[^:]*codex$/.test(String(node.props.testID ?? '')))[0];
    await act(async () => { await vi.waitFor(() => expect(codex(), screen.getTextContent()).toBeDefined(), { timeout: 30_000 }); });
    const row = codex()!;
    await screen.pressByTestIdAsync(row.props.testID);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(TRAY)).not.toBeNull(), { timeout: 30_000 }); });

    // One question about limits for all of them; the held one never starts.
    expect(lists).toHaveLength(1);
    expect(new Set(asked.map(({ taskId }) => taskId))).toEqual(new Set(['Cart', 'Form', 'Search', 'Table']));
    const first = new Map(asked.map(({ taskId, input }) => [taskId, input]));
    expect(first.get('Table')).toMatchObject({ take: { expectedVersion: 3, replaceAttempt: { sessionId: 'page' } },
        destination: { spawn: { executionTarget: { machineId: 'mac' } }, materialization: { directory: '/work/shop' } }, delivery: { configuredText: true } });
    await act(async () => { await vi.waitFor(() => expect(execute.mock.calls.filter(([action]) => action === 'session.stop').map(([, { sessionId }]) => sessionId)).toEqual(['page'])); });
    const said = screen.getTextContent();
    for (const words of ['stepIn.pieces.countGiven', 'stepIn.pieces.countNot', 'stepIn.pieces.countUnknown', 'stepIn.pieces.givenStays']) expect(said).toContain(words);

    await act(async () => { changed(); });
    asked.length = 0;
    await screen.pressByTestIdAsync(`${TRAY}-retry`);
    await act(async () => { await vi.waitFor(() => expect(asked.map(({ taskId }) => taskId).sort()).toEqual(['Form', 'Search']), { timeout: 30_000 }); });
    const second = new Map(asked.map(({ taskId, input }) => [taskId, input]));
    expect(second.get('Search')).toEqual(first.get('Search'));
    expect(second.get('Form')).toEqual({ ...first.get('Form'), take: { expectedVersion: 6 } });
    expect(execute.mock.calls.filter(([action]) => action === 'session.stop')).toHaveLength(1);
});

/** The job over the whole width with the chat away, alone or with Work open beside it. */
function WholeWidth(props: Readonly<{ beside: boolean }>) {
    const { serverId } = connection;
    const scopeId = createSessionPaneScopeId('lead', serverId);
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const [lifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const { read, taskItems } = readTasks(sources);
    const projected = { ...sources.projection, ...read };
    return <SessionViewerSourceAccountScopeProvider accountLifetime={lifetime}>
        <PaneMainColumnContext.Provider value={CHAT_AWAY}><AppPaneProvider>
            <SessionWorkSourcesProvider value={{ ...sources, taskItems, projection: projected }}>
                <Opened scopeId={scopeId} />
                {props.beside ? <View testID="work-pane"><SessionWorkView sessionId="lead" serverId={serverId} scopeId={scopeId} /></View> : null}
                <View testID="whole-width"><SessionWorkMapDetailsView sessionId="lead" serverId={serverId} scopeId={scopeId} /></View>
            </SessionWorkSourcesProvider>
        </AppPaneProvider></PaneMainColumnContext.Provider>
    </SessionViewerSourceAccountScopeProvider>;
}
const CHAT_AWAY: React.ContextType<typeof PaneMainColumnContext> = { hidden: true, canHide: true, folded: false, labels: { hideLabel: '', showLabel: '' }, identity: { name: 'Claude' },
    setHidden: () => {}, requestHidden: () => {}, toggle: () => {} };
function Opened({ scopeId }: Readonly<{ scopeId: string }>) {
    const { openDetailsTab } = useAppPaneScope(scopeId);
    React.useEffect(() => { openDetailsTab(createSessionWorkMapDetailsTab({ sessionId: 'lead' }), { intent: 'pinned' }); }, [openDetailsTab]);
    return null;
}

it.each([false, true])('acts on what is chosen over the whole width in one bar, in every view (Work beside it: %s)', async beside => {
    tasks = { Cart: tasks.Cart!, Menu: tasks.Menu!, Form: tasks.Form! };
    const screen = await renderScreen(<WholeWidth beside={beside} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
    const page = () => screen.findHostByTestId('whole-width')!;
    const inPage = (testID: string) => page().findAll(({ props, type }) => typeof type === 'string' && props.testID === testID).length;
    const bars = () => screen.root.findAll(({ props, type }) => typeof type === 'string' && props.testID === 'work-selection-bar').length;
    const check = async (title: string) => act(async () => {
        page().findAll(({ props }) => props.testID === `session-work-board-choose:${keyOf(title)}` && typeof props.onPress === 'function')[0]!.props.onPress({});
    });
    const resize = (width: number) => act(async () => { screen.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 0 } } }); });
    // Columns beside each other draw no cards in this environment: here they are chosen under each other.
    await resize(500);
    expect(inPage('work-message')).toBe(1);
    await check('Cart');
    await resize(1000);
    for (const view of ['board', 'map', 'timeline', 'board']) {
        await screen.pressByTestIdAsync(`session-work-wide-view:${view}`);
        expect([view, inPage('work-selection-bar'), bars(), inPage('work-message')]).toEqual([view, 1, 1, 0]);
    }
    await screen.pressByTestIdAsync('work-selection-end');
    expect([bars(), inPage('work-message')]).toEqual([0, 1]);

    await resize(500);
    await check('Cart');
    await check('Menu');
    await screen.pressByTestIdAsync('work-selection-accept');
    await act(async () => { await vi.waitFor(() => expect(inPage(TRAY)).toBe(1), { timeout: 30_000 }); });
    expect([tasks.Cart!.state, bars(), inPage('work-message')]).toEqual(['completed', 0, 1]);
}, 180_000);
