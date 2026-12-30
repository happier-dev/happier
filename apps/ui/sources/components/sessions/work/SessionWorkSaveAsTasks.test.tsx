import * as React from 'react';
import 'fake-indexeddb/auto';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InternalTaskPlanCreateAppliedSchema, InternalTaskPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createSessionFixture, findAllHostTestInstances, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The calls that leave for the Home.
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...original,
        createFrontDoorActionExecute: (executor, options) => original.createFrontDoorActionExecute(executor ?? {
            execute: (id, input) => execute(id, input), executeConfirmed: (id, input) => execute(id, input),
        }, options),
    } satisfies typeof original;
});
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
const { useWorkSelection } = await import('./workSelection');
const { useWorkShowPreference, useWorkViewPreference } = await import('./workViewPreference');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ensureSessionDraftRepositoryHydrated, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let initial: ReturnType<typeof storage.getState>;
/** Tasks that stood there before the press. */
let todos: readonly object[];
const LINE = 'work-tasks-saved';

beforeEach(async () => {
    todos = [];
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://work-save-place.test', serverIdentityId: 'srv_work_save_place', accountId: 'nora',
        request: async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return Response.json({}, { status: 404 });
        },
    });
    const { serverId } = connection;
    const scope = { serverId, accountId: 'nora' };
    execute.mockReset().mockImplementation(async (action: string, input: unknown) => {
        if (action === 'tasks.internal.list') return { ok: true, result: { status: 'ok', scope, todos, undoneOrder: [], completedOrder: [] } };
        if (action !== 'tasks.internal.create') return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
        const { plan } = InternalTaskPlanCreateInputSchema.parse(input);
        return { ok: true, result: InternalTaskPlanCreateAppliedSchema.parse({ status: 'plan_applied', scope, jobTaskId: 'job',
            tasks: plan.tasks.map(({ id }) => ({ planTaskId: id, taskId: `saved-${id}` })) }) };
    });
    initial = storage.getState();
    await ensureSessionDraftRepositoryHydrated(getActiveServerAccountScope()!);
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

let menu: readonly { inlineTestID?: string; onPress?: () => void }[] = [];
let work: Readonly<{ view: string; show: string; selecting: boolean }>;
let begin: (view: 'list' | 'timeline') => void;
/** The menu "…" of the pane's head, and what the person chose for this Work. */
function Probe() {
    const scope = getActiveServerAccountScope()!;
    const selection = useWorkSelection();
    const [view, setView] = useWorkViewPreference(scope, 'lead', 'list');
    const [show, setShow] = useWorkShowPreference(scope, 'lead');
    menu = usePublishedPaneHeaderContent('work')?.menuActions ?? [];
    work = { view, show, selecting: selection.selecting };
    begin = next => { setView(next); setShow('agents'); selection.select(['session:page']); };
    return null;
}
function Work() {
    const { serverId } = connection;
    const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
    const sources = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
        ownerMetadata: storage.getState().sessions.lead?.metadata ?? null, agentActivity: activity });
    const at = { sessionId: 'lead', serverId, scopeId: createSessionPaneScopeId('lead', serverId) };
    return <SessionWorkSourcesProvider value={sources}>
        <AppPaneProvider><PaneHeaderSlotProvider>
            <Probe />
            <PaneHeaderSlotScope slotKey="work"><View testID="the-pane"><SessionWorkView {...at} /></View></PaneHeaderSlotScope>
            <View testID="the-page"><SessionWorkMapDetailsView {...at} /></View>
        </PaneHeaderSlotProvider></AppPaneProvider>
    </SessionWorkSourcesProvider>;
}
async function open(view: 'list' | 'timeline') {
    const screen = await renderScreen(<Work />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
    await act(async () => { screen.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 0 } } }); });
    await act(async () => { begin(view); });
    expect(work).toEqual({ view, show: 'agents', selecting: true });
    const linesIn = (place: 'the-pane' | 'the-page') => findAllHostTestInstances(screen.findHostByTestId(place)!, node => node.props.testID === LINE).length;
    return Object.assign(screen, { lines: () => ({ pane: linesIn('the-pane'), page: linesIn('the-page') }) });
}
const saveFromPane = () => act(async () => { menu.find(({ inlineTestID }) => inlineTestID === 'session-work-more.work.saveAsTasks')!.onPress!(); });
const writes = () => execute.mock.calls.filter(([action]) => action === 'tasks.internal.create').length;

it('answers in the pane where it was pressed and shows all of what was added on the Board', async () => {
    const screen = await open('list');
    await saveFromPane();
    await vi.waitFor(() => expect(work).toEqual({ view: 'board', show: 'everything', selecting: false }));
    expect(screen.lines()).toEqual({ pane: 1, page: 0 });
    expect(writes()).toBe(1);
});

it('answers over the whole page when pressed there, once, also as its view changes', async () => {
    const screen = await open('timeline');
    await screen.pressByTestIdAsync('session-work-wide-more');
    await screen.pressByTestIdAsync('work.saveAsTasks');
    await vi.waitFor(() => expect(work).toEqual({ view: 'board', show: 'everything', selecting: false }));
    expect(screen.lines()).toEqual({ pane: 0, page: 1 });
    await saveFromPane();
    await vi.waitFor(() => expect(screen.lines()).toEqual({ pane: 1, page: 0 }));
    // The press in the pane is a second save; the change from Timeline to Board was none.
    await vi.waitFor(() => expect(writes()).toBe(2));
});

it('leaves the view, the filter and the chosen rows alone when nothing was added', async () => {
    todos = [{ id: 'earlier', title: 'Page', done: false, state: 'started', createdAt: 1, updatedAt: 2, claimedAt: 2, attemptBinding: { sessionId: 'page' } }];
    const screen = await open('list');
    await saveFromPane();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.planOutput.workAlreadySaved'));
    expect(work).toEqual({ view: 'list', show: 'agents', selecting: true });
    expect(writes()).toBe(0);
});
