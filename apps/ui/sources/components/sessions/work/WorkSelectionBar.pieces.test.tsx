import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, type AcpCatalogRecordV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The calls that leave for the Home.
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => Object.assign(execute, { confirmed: execute }) }));
installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key, params) => key.startsWith('session.agentAuthRequired.') ? `${key} ${params?.agent}` : key });
    },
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
let starts: ((action: string, input: unknown, context?: { externalActionTarget?: unknown }) => unknown) | undefined;
/** The person's order of open Tasks. */
let order: string[];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;
let acpCatalog: AcpCatalogRecordV1 | undefined;

beforeEach(async () => {
    starts = undefined;
    acpCatalog = undefined;
    order = ['Table', 'Cart', 'Form', 'Pages'];
    tasks = {
        Cart: { state: 'ready_for_review', version: 4, returnToAccept: 4 }, Menu: { state: 'ready_for_review', version: 7, returnToAccept: 6 },
        Form: { state: 'unstarted', version: 2 }, Table: { state: 'started', version: 3, claim: { sessionId: 'page' } },
        Search: { state: 'started', version: 5, claim: { sessionId: 'search' } },
    };
    // The Home answers at the version the person saw, and refuses any other.
    execute.mockReset().mockImplementation(async (action: string, input: { taskId: string; expectedVersion: number; state?: string; claim?: { kind: string } }, context) => {
        if (action === 'tasks.internal.reorder') {
            const { sourceId } = input as unknown as { sourceId: string };
            if (!order.includes(sourceId)) return { ok: true, result: { status: 'refused', reason: 'todo_reorder_stale' } };
            order = [sourceId, ...order.filter(id => id !== sourceId)];
            return { ok: true, result: { status: 'applied' } };
        }
        const other = starts?.(action, input, context);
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
        request: createSessionReadBatchFetchBoundary(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === ACP_CATALOG_ROWS_ROUTE_V1 && acpCatalog) return Response.json({
                status: 'present', revision: 1, content: { t: 'plain', v: acpCatalog },
            });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v2/sessions/helper') return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id: 'helper', active: true, metadataVersion: 1,
                metadata: { flavor: 'codex', machineId: 'mac', path: '/work/shop', host: 'mac' },
            }) });
            return Response.json({}, { status: 404 });
        }),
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
function Chooser({ rowKey = keyOf }: { rowKey?: (id: string) => string } = {}) {
    const { select } = useWorkSelection();
    choose = titles => select(titles.map(rowKey));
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
    starts = (action, value, context) => {
        const { serverId } = connection;
        if (action === 'tasks.internal.list') {
            lists.push(value);
            return { ok: true, result: { status: 'ok', scope: { serverId, accountId: 'nora' }, undoneOrder: [], completedOrder: [], labelCatalog: [], todos: Object.entries(tasks).map(([id, { state, version }]) => ({
                id, title: id, state, version, done: false, createdAt: 1, updatedAt: 1,
                readiness: id === 'Pages' ? { ready: false, reason: 'on_hold', taskId: 'Pages', hold: { at: 1, by: { kind: 'person', accountId: 'nora' } } } : { ready: true } })) } };
        }
        if (action !== 'action.invoke') return undefined;
        // The App knows this Action only from the computer the start names.
        if (!context?.externalActionTarget) return { ok: false, errorCode: 'plugin_surface_action_projection_unavailable', error: 'plugin_surface_action_projection_unavailable' };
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

it.each(['completed', 'failed'] as const)('names the configured agent on a %s Give to report', async (status) => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { fileURLToPath } = await import('node:url');
    const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
    const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
    const { createReducer, reducer } = await import('@happier-dev/session-core/reducer');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
    const { TranscriptEventRow } = await import('@/components/sessions/transcript/events/TranscriptEventRow');
    const { MessageView } = await import('@/components/sessions/transcript/MessageView');
    const { WorkGiveVerb } = await import('./WorkGiveVerb');
    const { serverId, credentials } = connection;
    const catalogTitle = 'Letter agent';
    acpCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: 'shop', name: 'shop', title: catalogTitle,
        launch: { kind: 'npm', package: 'fixture', version: '1.0', args: [] }, createdAt: 1, updatedAt: 1,
    }] });

    const onGive = vi.fn<React.ComponentProps<typeof WorkGiveVerb>['onGive']>();
    const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    const menu = await renderScreen(<WorkGiveVerb lead={{ sessionId: 'lead', serverId, expectedAccountId: 'nora' }}
        applies={1} total={1} holderAgentIds={new Set()} busy={false} disabled={false} onGive={onGive} />, { wrapper });
    await menu.pressByTestIdAsync('work-selection-give');
    const definition = () => menu.root.findAll(node => typeof node.type === 'string'
        && /^work-give-to:.*:definition:shop$/.test(String(node.props.testID ?? '')))[0];
    await vi.waitFor(() => expect(definition(), menu.getTextContent()).toBeDefined());
    expect(menu.getTextContent()).toContain(catalogTitle);
    await menu.pressByTestIdAsync(definition()!.props.testID);
    const chosen = onGive.mock.calls[0]?.[0];
    if (chosen?.agentTarget.kind !== 'agent' || !chosen.agentTarget.definitionId) throw new Error('Expected the configured Agent to be chosen');
    await menu.unmount();

    const workerId = 'returned-shop-work';
    const selection = buildConfiguredAcpAgentSelectionV1(chosen.agentTarget.definitionId);
    const metadata = { flavor: selection.flavor, runtimeDescriptorV1: selection.runtimeDescriptorV1, machineId: chosen.machineId, path: chosen.directory, host: 'mac',
        acpConfiguredBackendV1: { v: 1 as const, updatedAt: 1, backendId: chosen.agentTarget.definitionId, title: 'The old title' } };
    const row = buildSessionListRenderableFromSession(createSessionFixture({ id: workerId, serverId, metadata }));
    storage.getState().applyServerScopedSessionListRows(serverId, [row], { source: 'query', mode: 'append' });

    // Run the real CLI source projection with only its Home read and journal write at the test boundary.
    const repo = new URL('../../../../../../', import.meta.url);
    const loader = new URL('packages/cli-common/registerSourceRuntime.mjs', repo);
    const cli = new URL('apps/cli/', repo);
    const turn = { id: 'shop-turn', status };
    const source = { id: workerId, encryptionMode: 'plain', metadata: JSON.stringify(metadata), metadataVersion: 1,
        active: true, activeAt: 1, updatedAt: 1, latestTurnId: turn.id, latestTurnStatus: turn.status };
    const { stdout } = await promisify(execFile)(process.execPath, [
        '--conditions=happier-source', '--import', loader.href, '--input-type=module', '-e', `
        import { RequestError } from '@agentclientprotocol/sdk/unstable';
        import { AcpAgentPeer } from './src/agent/acp/connection/AcpAgentPeer.ts';
        import { createPublicAcpDiagnostic } from './src/agent/acp/runtime/publicSession/diagnostic.ts';
        import { classifyPrimarySessionRuntimeIssue } from './src/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue.ts';
        import { projectRuntimeIssueForServer } from './src/api/session/client/transport/mutations/projectRuntimeIssueForServer.ts';
        import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
        import { createSessionFollowSourceHydrator } from './src/agent/runtime/session/follow/sessionFollowSourceHydrator.ts';
        import { createRuntimeFailureTranscriptProjector } from './src/agent/runtime/session/transcripts/runtimeFailureTranscript.ts';
        import { createHostWorkerUpdatePublication } from './src/agent/runtime/session/contextOnly/hostWorkerUpdatePublication.ts';
        import { SessionFollowInputV1Schema, resolveSessionFollowTurnEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
        const { source, turn } = JSON.parse(process.argv[1]);
        let failureRow;
        const agentId = resolveAgentIdFromSessionMetadata(JSON.parse(source.metadata));
        if (turn.status === 'failed') {
            const peer = new AcpAgentPeer({ request: async () => { throw new RequestError(-32000, 'Authentication required'); } }, new AbortController().signal);
            const error = await peer.newSession({ cwd: '/work/shop', mcpServers: [] }).catch(error => error);
            const diagnostic = createPublicAcpDiagnostic('acp_session_start_failed', error.message, error);
            const issue = classifyPrimarySessionRuntimeIssue({ provider: agentId, cause: 'session_error',
                startupPhase: 'client_start', error: diagnostic });
            source.lastRuntimeIssue = projectRuntimeIssueForServer(issue);
            const projectFailure = createRuntimeFailureTranscriptProjector({ provider: agentId, providerName: 'Custom agent', session: {
                sessionId: source.id,
                enqueueAgentMessageCommitted: async (agentId, data, { meta }) => {
                    if (data.type === 'message') failureRow = { role: 'agent', content: { type: 'acp', agentId, data }, meta };
                    return { persisted: true, delivered: true, committedSequence: 1 };
                },
            } });
            await projectFailure({ kind: 'turn-failed', sessionId: source.id, turnId: turn.id, diagnostic, emittedAtMs: 2 },
                { issue, terminalSourceMessage: { messageSeq: 2 } });
        }
        const assistant = { role: 'agent', content: { type: 'acp', agentId,
            data: { type: 'message', message: 'The checkout now shows opening hours.' } } };
        const messages = turn.status === 'completed' ? [{ id: 'shop-answer', seq: 1, localId: null, createdAt: 1, content: { t: 'plain', v: assistant } }] : [];
        const session = { sessionId: 'lead', runSessionFollowSourceRequest: ({ request }) => request() };
        const hydrate = createSessionFollowSourceHydrator({
            session, credentials: { token: 'test-token' },
            sourceMaterialResolver: { installPreparedDataKey: () => 'installed', resolveForHydration: () => ({ mode: 'plain' }) },
            deps: { fetchRunnerSourceProjection: async () => ({ source, messages, terminalTurnFinishedAt: 2 }) },
        });
        const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
            original: { sourceSessionId: source.id, sourceTurn: turn }, event: resolveSessionFollowTurnEventV1(turn) });
        const result = await hydrate({ signal: new AbortController().signal, observation: {
            kind: 'admitted_input', localInputId: 'followed-shop', sourceSessionId: source.id, destinationSessionId: 'lead',
            delivery, userMessageSeq: 1, effectiveDelivery: null,
            delivered: { transcriptSeq: 0, turn: null }, observed: { transcriptSeq: 1, turn },
        } });
        if (!result?.workerUpdate) throw new Error('The stored worker response did not produce a result');
        const localId = 'shop-report';
        const publisher = createHostWorkerUpdatePublication({ agentId: 'codex', getSession: () => ({
            ...session,
            enqueueAgentMessageCommitted: async (agentId, data) => {
                process.stdout.write(JSON.stringify({ report: { role: 'agent', content: { type: 'acp', agentId, data } }, failureRow }));
                return { persisted: true, delivered: true, committedSequence: 1 };
            },
        }) });
        await publisher.commitWorkerUpdateEvents([{ localId, update: result.workerUpdate }]);
        `, JSON.stringify({ source, turn }),
    ], { cwd: fileURLToPath(cli), env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('tsconfig.json', cli)) } });
    const stored = JSON.parse(stdout);
    const raw = normalizeRawMessage('shop-report', 'shop-report', 2, stored.report, { seq: 1 });
    if (!raw) throw new Error('Expected a stored result record');
    const [report] = reducer(createReducer(), [raw]).messages;
    if (report?.kind !== 'agent-event' || report.event.type !== 'worker-update') throw new Error('Expected a worker report row');
    if (status === 'completed') expect(report.event.update.result).toBe('The checkout now shows opening hours.');
    else expect(report.event.update.runtimeIssueV1).toMatchObject({ code: 'provider_endpoint_auth_required', source: 'auth_error',
        failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: -32000 } });

    const card = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="lead" serverId={serverId}>
        <TranscriptEventRow event={report.event} sessionId="lead" serverId={serverId} messageId={report.id} />
    </AppSessionTranscriptSourceProvider>, { wrapper });
    if (status === 'failed') {
        expect.soft(card.findHostByTestId('worker-update-issue')?.props.children, card.getTextContent()).toBe(`session.agentAuthRequired.message ${catalogTitle}`);
        const rawFailure = normalizeRawMessage('shop-failure', 'shop-failure', 2, stored.failureRow, { seq: 1 });
        if (!rawFailure) throw new Error('Expected the committed failure row');
        const [failure] = reducer(createReducer(), [rawFailure]).messages;
        if (failure?.kind !== 'agent-text') throw new Error('Expected an agent failure message');
        const chat = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={workerId} serverId={serverId}>
            <MessageView message={failure} metadata={null} sessionId={workerId} serverId={serverId} />
        </AppSessionTranscriptSourceProvider>, { wrapper });
        expect.soft(chat.getTextContent()).toContain(`agentAuthRequired.message ${catalogTitle}`);
    }
    expect(card.findHostByTestId('worker-update-engine')?.props.children, card.getTextContent()).toBe(catalogTitle);
});

it('says which computer trouble kept a new agent from starting', async () => {
    starts = (action, value) => {
        if (action === 'tasks.internal.list') return { ok: true, result: { status: 'ok', scope: { serverId: connection.serverId, accountId: 'nora' }, undoneOrder: [], completedOrder: [], labelCatalog: [],
            todos: Object.entries(tasks).map(([id, { state, version }]) => ({ id, title: id, state, version, done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } })) } };
        if (action !== 'action.invoke') return undefined;
        // The start itself found nobody answering on the computer, or the Home did before it.
        return (value as { input: { display: { title: string } } }).input.display.title === 'Cart'
            ? { ok: true, result: { v: 1, type: 'creationFailed', failureCode: 'incompatible_target', creationKey: 'key', spawnFailure: { type: 'error', code: 'incompatible_target', retryable: false, incompatibleTarget: { reason: 'daemon_rpc_unavailable' } } } }
            : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
    };
    const screen = await open();
    await pick('Cart', 'Form');
    await screen.pressByTestIdAsync('work-selection-give');
    const codex = () => screen.root.findAll(node => typeof node.type === 'string' && /^work-give-to:[^:]+:[^:]*codex$/.test(String(node.props.testID ?? '')))[0];
    await act(async () => { await vi.waitFor(() => expect(codex(), screen.getTextContent()).toBeDefined(), { timeout: 30_000 }); });
    await screen.pressByTestIdAsync(codex()!.props.testID);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(TRAY)).not.toBeNull(), { timeout: 30_000 }); });
    // Two different reasons stand with their pieces, one press away.
    await screen.pressByTestIdAsync(`${TRAY}-each`);
    const said = screen.getTextContent();
    expect(said).toContain('newSession.daemonRpcUnavailableBody');
    expect(said).toContain('errors.machineNotAnswering');
    expect(said).not.toContain('errors.operationFailed');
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

function WritePane() {
    const { serverId } = connection;
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const item = (id: string, run: boolean, writable = true): WorkItem => ({
        key: id, title: id, agentId: 'codex', kind: run ? 'background_run' : 'session',
        facts: [], level: 0, parentKey: null, progress: null, status: { bucket: 'working', state: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        open: run ? { kind: 'agent_activity', entryId: id, subagentId: null, runId: id } : { kind: 'session', sessionId: id },
        ...(writable ? { changeAddress: { leadSessionId: 'lead', expectedAccountId: 'nora',
            target: run ? { serverId, sessionId: 'lead', runId: id } : { serverId, sessionId: id } } } : { takesMessages: false }),
    });
    const workers = [item('helper', false), item('scribe', true), item('reviewer', true), item('quiet', true, false)];
    const rows = new Map(workers.map(worker => [worker.key, worker]));
    const { taskItems, read } = readTasks(sources);
    const pieces = read.pieces.filter(piece => piece.title === 'Table' || piece.title === 'Search')
        .map(piece => ({ ...piece, workerKeys: ['scribe'] }));
    return <SessionWorkSourcesProvider value={{ ...sources, taskItems }}>
        <WorkSelectionProvider rowKeys={new Set([...rows.keys(), ...pieces.map(piece => piece.key)])}>
            <WorkStopsProvider sessionId="lead" binding={sources.operationBinding} rows={rows}>
                <Chooser rowKey={id => id} /><WorkSelectionBar groups={{ needsYou: [], working: workers, recent: [], archived: [] }} pieces={pieces} />
            </WorkStopsProvider>
        </WorkSelectionProvider>
    </SessionWorkSourcesProvider>;
}

function openWriter() {
    return renderScreen(<WritePane />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
    });
}

type MessageCall = {
    sessionId: string | { selector: 'sessions'; addresses: { serverId: string; sessionId: string }[] };
    recipient?: { kind: 'execution_run'; runId: string };
    message: string;
    localId: string;
};

function answerMessages(failFirst?: string) {
    const recipients: { sessionId: string; runId?: string; message: string; localId: string }[] = [];
    starts = (action, value) => {
        if (action !== SESSION_MESSAGE_SEND_ACTION_ID_V1) return undefined;
        const input = value as MessageCall;
        const addresses = typeof input.sessionId === 'string'
            ? [{ sessionId: input.sessionId, serverId: connection.serverId }] : input.sessionId.addresses;
        const results = addresses.map(target => {
            const runId = input.recipient?.runId;
            const fail = runId !== undefined && runId === failFirst && !recipients.some(row => row.runId === runId);
            recipients.push({ sessionId: target.sessionId, ...(runId ? { runId } : {}), message: input.message, localId: input.localId });
            return { target, result: fail ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }
                : { ok: true, result: { status: 'accepted', localId: input.localId } } };
        });
        return typeof input.sessionId === 'string' ? results[0]!.result : { ok: true, result: { kind: 'fanout', results } };
    };
    return recipients;
}

async function draftFor(screen: Awaited<ReturnType<typeof openWriter>>) {
    const { AgentInput } = await import('@/components/sessions/agentInput');
    const composer = () => screen.findByType<typeof AgentInput>(AgentInput).props;
    expect(screen.findByTestId('bulk-compose-bar')).not.toBeNull();
    await act(async () => { composer().onChangeText?.('Please send your findings'); });
    await expect.poll(() => composer().isSendDisabled).toBe(false);
    return composer;
}

it('writes to two Runs in the lead without writing to the lead or to a helper that cannot receive input', async () => {
    const deliveries = answerMessages();
    const screen = await openWriter();
    await pick('quiet');
    expect(screen.findByTestId('bulk-compose-bar')).toBeNull();
    await pick(keyOf('Table'), keyOf('Search'), 'reviewer', 'quiet');
    const composer = await draftFor(screen);
    await act(async () => {
        const send = composer().onSend;
        send?.();
        send?.();
    });
    expect(deliveries.map(({ sessionId, runId, message }) => [sessionId, runId, message])).toEqual([
        ['lead', 'scribe', 'Please send your findings'], ['lead', 'reviewer', 'Please send your findings'],
    ]);
    expect(new Set(deliveries.map(({ localId }) => localId)).size).toBe(2);
    expect(screen.findByTestId('bulk-compose-results')).not.toBeNull();
    expect(screen.getTextContent()).toContain('scribe');
    expect(screen.getTextContent()).toContain('reviewer');
});

it('writes to Sessions and Runs together and retries only the Run that failed', async () => {
    const deliveries = answerMessages('reviewer');
    const screen = await openWriter();
    await pick('helper', 'scribe', 'reviewer', 'quiet');
    const composer = await draftFor(screen);
    await act(async () => { composer().onSend?.(); });
    expect(deliveries.map(({ sessionId, runId }) => [sessionId, runId])).toEqual([
        ['helper', undefined], ['lead', 'scribe'], ['lead', 'reviewer'],
    ]);
    const attempted = deliveries[2];
    expect(screen.findByTestId('bulk-compose-retry:scribe')).toBeNull();
    await screen.pressByTestIdAsync('bulk-compose-retry:reviewer');
    expect(deliveries.slice(3)).toEqual([attempted]);
    expect(screen.findByTestId('bulk-compose-retry:reviewer')).toBeNull();
});
