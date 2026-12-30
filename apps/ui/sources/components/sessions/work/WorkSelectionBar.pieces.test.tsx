import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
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

type Task = { state: string; version: number; returnToAccept?: number; claim?: { sessionId: string } };
/** The Tasks as the Home keeps them. A pane reads them again after `changed`. */
let tasks: Record<string, Task>;
let changed: () => void = () => {};
/** The person's order of open Tasks. */
let order: string[];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;

beforeEach(async () => {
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
    storage.setState({ sessionListRowsByServerId: {}, sessions: { lead: createSessionFixture({ id: 'lead', serverId: connection.serverId }) } });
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
function Pane() {
    const { serverId } = connection;
    const [, again] = React.useReducer((count: number) => count + 1, 0);
    changed = again;
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const facts = Object.entries(tasks).map(([taskId, task]) => ({ title: taskId, task: { address: { ownerAccountId: 'nora', taskId }, ...task, ...(task.state === 'unstarted' ? { readiness: { ready: true } } : {}) } }));
    const taskItems = { sessionId: 'lead', scope: { serverId, accountId: 'nora' }, items: { linkedRefs: [], complete: true,
        items: new Map(facts.map(item => [buildWorkBoardItemKeyV1({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId, id: item.title } }), item])) } } as unknown as typeof sources.taskItems;
    const { pieces: read } = projectWorkPieces(facts.map(({ title, task }) =>
        projectSessionWorkTaskPiece({ ...task, title } as unknown as Parameters<typeof projectSessionWorkTaskPiece>[0], 'lead', 'nora')), []);
    const pieces = read.map(piece => piece.title === 'Search' && tasks.Search!.state === 'started' ? { ...piece, group: 'failed' as const }
        : piece.title === 'Table' ? { ...piece, group: 'working' as const } : piece);
    return <SessionWorkSourcesProvider value={{ ...sources, taskItems }}>
        <WorkSelectionProvider rowKeys={new Set(pieces.map(({ key }) => key))}>
            <Chooser /><WorkSelectionBar groups={{ needsYou: [], working: [], recent: [] }} pieces={pieces} />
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
