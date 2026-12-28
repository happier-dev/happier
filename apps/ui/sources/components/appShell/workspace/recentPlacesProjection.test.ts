import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { sessionMruState, rememberSessionVisit } from '@/sync/domains/session/navigation/recentSessions';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { resolveCompactAppDestinations } from '../destinations/compactAppDestinationCatalog';
import { createWorkspaceState, reduceWorkspaceState, type WorkspaceTab } from './workspaceState';
import { readRecentPlaces } from './recentPlacesProjection';
import { createRecentPlacesSwitcher } from './recentPlaces';
import {
    closeDesktopAppWindowTab, focusDesktopAppWindow, focusDesktopAppWindowTab, getDesktopAppWindowWorkspaceLayouts,
    getDesktopAppWindowTabPresentations, getDesktopAppWindows, openDesktopAppWindow, registerDesktopAppWindowWorkspace,
    returnDesktopAppWindowTab,
} from '@/desktop/window/appWindowRuntime';
import { appPaneReduce, createAppPaneState } from '../panes/model/appPaneReducer';
import { listPaneWindowTabs, preparePaneTabWindowTransfer, resolvePaneTabWindowTarget } from '../panes/paneTabWindowTransfer';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { createWorkspaceActionAdapter, type WorkspaceActionOutcome } from './workspaceActions';
import { createWorkspaceNavigationAdapter } from './workspaceNavigationAdapter';

const host = vi.hoisted(() => ({ invoke: vi.fn(), events: new Map<string, (payload: unknown) => void>() }));
// Native window IPC is the boundary; projection, workspace layouts and lifecycle stay real.
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    getDesktopHostWindowLabel: () => 'test',
    getDesktopHostAvailability: async () => ({ windows: { kind: 'available' } }),
    invokeDesktopHost: host.invoke,
    listenDesktopHostEvent: async (event: string, listener: (payload: unknown) => void) => {
        host.events.set(event, listener); return () => host.events.delete(event);
    },
}));

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
const tab = (id: string): WorkspaceTab => ({ id, target: { kind: 'session', params: { id, serverId: 'home-a' } }, pinned: true, preview: false });
let scope: Awaited<ReturnType<typeof activateStorageAccountScope>>;
let baseline: ReturnType<typeof storage.getState>;
beforeEach(async () => {
    baseline = storage.getState();
    scope = await activateStorageAccountScope({ serverId: 'home-a', accountId: 'alice' });
    sessionMruState.set('order', []);
});
afterEach(() => { setScreenSharingPrivacyActive(false); sessionMruState.set('order', []); scope.dispose(); storage.setState(baseline, true); });

describe('workspace recent places projection', () => {
    it('orders focused-group MRU, other groups, then unopened recent Sessions without a second visit writer', () => {
        let state = createWorkspaceState(tab('a'));
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('c') });
        state = reduceWorkspaceState(state, { type: 'splitTab', tabId: 'c', sourceGroupId: 'group:1', targetGroupId: 'group:1', newGroupId: 'group:2', axis: 'row', placement: 'after', availableSizePx: 1200, minimumFirstSizePx: 320, minimumSecondSizePx: 320 });
        storage.setState({ ordinarySessionListMembershipByServerId: { 'home-a': ['a', 'b', 'c', 'd'] },
            sessionListRowsByServerId: { 'home-a': Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id, createSessionListRenderableSessionFixture({ id })])) } });
        for (const id of ['d', 'a', 'c']) rememberSessionVisit(buildServerScopedSessionKey(id, 'home-a'));
        const order = [...sessionMruState.read('order') as readonly string[]];
        expect(readRecentPlaces(state, catalog).map(place => place.id)).toEqual(['tab:c', 'tab:b', 'tab:a', `session:${buildServerScopedSessionKey('d', 'home-a')}`]);
        expect(sessionMruState.read('order')).toEqual(order);
    });

    it('marks each place like the palette and names Home or Machine only when they tell places apart', () => {
        const development = createMachineFixture({ id: 'machine-a', metadata: createMachineMetadataFixture({ host: 'devbox', displayName: 'Development' }) });
        const laptop = createMachineFixture({ id: 'machine-b', metadata: createMachineMetadataFixture({ host: 'laptop', displayName: 'Laptop' }) });
        storage.setState({ machines: { [development.id]: development, [laptop.id]: laptop }, machineListByServerId: { 'home-a': [development, laptop] },
            sessionListRowsByServerId: { 'home-a': {
                a: createSessionListRenderableSessionFixture({ id: 'a', metadata: { path: '/repo', machineId: development.id, flavor: 'codex' } }),
                b: createSessionListRenderableSessionFixture({ id: 'b', metadata: { path: '/repo', machineId: laptop.id } }),
            } } });
        let state = createWorkspaceState(tab('a'));
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: { id: 'inbox', target: { kind: 'inbox', params: {} }, pinned: true, preview: false } });
        const onOneMachine = readRecentPlaces(state, catalog);
        expect(onOneMachine.map(place => [place.subtitle, place.mark])).toEqual([
            ['', { kind: 'icon', icon: 'tray' }],
            ['', { kind: 'agent', agentId: 'codex' }],
        ]);
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        expect(readRecentPlaces(state, catalog).map(place => place.subtitle)).toEqual(['Laptop', '', 'Development']);
    });

    it('keeps recent Sessions from connected Homes distinct when their Session ids match', () => {
        storage.setState({ ordinarySessionListMembershipByServerId: { 'home-a': ['same'], 'home-b': ['same'] },
            sessionListRowsByServerId: {
                'home-a': { same: createSessionListRenderableSessionFixture({ id: 'same' }) },
                'home-b': { same: createSessionListRenderableSessionFixture({ id: 'same' }) },
            } });
        rememberSessionVisit(buildServerScopedSessionKey('same', 'home-b'));
        const places = readRecentPlaces(createWorkspaceState(tab('same')), catalog);
        expect(places.map(place => place.id)).toEqual(['tab:same', `session:${buildServerScopedSessionKey('same', 'home-b')}`]);
        expect(places[1].request.input).toEqual({ sessionId: 'same', serverId: 'home-b' });
    });

    it('omits private Session tabs and recent Sessions while sharing rather than exposing their Machine context', () => {
        storage.setState({ settingsScope: storage.getState().profileScope,
            settings: { ...storage.getState().settings, sessionListHiddenTagIdsWhileRecording: { 'home-a': ['private'] } } });
        storage.getState().setSessionTagAssignmentsOptimistic('home-a', 'secret', ['private']);
        setScreenSharingPrivacyActive(true);
        expect(readRecentPlaces(createWorkspaceState(tab('secret')), catalog)).toEqual([]);
    });

    it('returns the lifecycle owner\'s unavailable result when a captured tab closes', async () => {
        let state = createWorkspaceState({ ...tab('a'), pinned: false });
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        const commits: string[] = [];
        const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
            dispatch: action => { state = reduceWorkspaceState(state, action); }, createId: () => 'new', onChange: () => {},
            transport: { commit: href => { commits.push(href); } } });
        const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => null, createId: () => 'new' });
        let outcome: WorkspaceActionOutcome | Promise<WorkspaceActionOutcome> | undefined;
        const switcher = createRecentPlacesSwitcher({ read: () => readRecentPlaces(state, catalog), restoreFocus: () => {},
            activate: place => { outcome = execute('workspace.tabs.activate', place.request.input); } });
        switcher.cycle(1); // b is current, a is the highlighted previous tab
        state = reduceWorkspaceState(state, { type: 'closeTabs', groupId: 'group:1', tabIds: ['a'], newTab: tab('unused') });
        switcher.commit();
        expect(await outcome).toMatchObject({ ok: false, errorCode: 'workspace_tab_not_found' });
        expect(commits).toEqual([]);
    });

    it('focuses a detached Details file once and withholds it while its Session is private', async () => {
        host.invoke.mockImplementation(async (command: string, args?: { record?: { windowId: string } }) => {
            if (command === 'desktop_app_window_restore') return [];
            if (command === 'desktop_app_window_placement') return { frame: null, previousFrame: null, workArea: null };
            if (command === 'desktop_app_window_open') return { windowId: args!.record!.windowId, ready: true, reused: false };
        });
        const owner = { serverId: 'home-a', accountId: 'alice', layoutId: 'main' };
        const scopeId = createSessionPaneScopeId('a', owner.serverId);
        const tabKey = 'file:/repo/notes.txt';
        const address = { kind: 'paneTab' as const, ...owner, scopeId, tabKey };
        let paneState = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openDetailsTab', scopeId,
            tab: { key: tabKey, kind: 'file', title: 'notes.txt', resource: { path: '/repo/notes.txt' } }, openAs: 'pinned' });
        // The pane operations under test only read the reducer snapshot; no mounted pane driver is needed.
        const pane = { getReadState: () => paneState } as Parameters<typeof listPaneWindowTabs>[0];
        let state = createWorkspaceState(tab('a'));
        const dispatch = (action: Parameters<typeof reduceWorkspaceState>[1]) => { state = reduceWorkspaceState(state, action); };
        const dispose = registerDesktopAppWindowWorkspace({ windowId: 'main', layoutId: 'main', scope: owner,
            getState: () => state, dispatch, catalog, activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 },
            panes: {
                list: target => listPaneWindowTabs(pane, { ...target, scopeIds: [target.scopeId] }),
                prepare: target => preparePaneTabWindowTransfer(pane, target),
                resolveTarget: target => resolvePaneTabWindowTarget(pane, target),
                setPresentation: (target, windowId) => { paneState = appPaneReduce(paneState, {
                    type: 'setDetailsTabPresentation', scopeId: target.scopeId, tabKey: target.tabKey,
                    presentation: windowId ? { windowId } : null,
                }); },
                clearPresentations: () => {}, activate: () => {}, close: async () => false, move: async () => false,
            },
        });
        try {
            const opened = await openDesktopAppWindow({ target: address });
            if (opened.status !== 'opened') throw new Error('Expected a detached Details window');
            const places = readRecentPlaces(state, catalog);
            expect(places.slice(1)).toEqual([expect.objectContaining({
                title: 'notes.txt', request: { actionId: 'workspace.tabs.activate', input: { address } },
            })]);
            host.invoke.mockClear();
            const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
                dispatch, createId: () => 'new', onChange: () => {}, transport: { commit: () => {} } });
            const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, owner,
                readCanvas: () => null, createId: () => 'new', appWindows: {
                    scope: owner, readWindows: () => getDesktopAppWindows(owner),
                    activateWindow: id => focusDesktopAppWindow(id, owner), readLayouts: () => getDesktopAppWindowWorkspaceLayouts(owner),
                    readPresentations: getDesktopAppWindowTabPresentations, activateTab: focusDesktopAppWindowTab,
                    returnTab: returnDesktopAppWindowTab, closeTab: closeDesktopAppWindowTab,
                } });
            let activation: Promise<WorkspaceActionOutcome> | null = null;
            const switcher = createRecentPlacesSwitcher({ read: () => places, restoreFocus: () => {}, activate: place => {
                if (place.request.actionId !== 'workspace.tabs.activate') throw new Error('Expected to activate a workspace tab');
                activation = execute.presented(place.request.actionId, place.request.input);
            } });
            switcher.cycle(1);
            expect(host.invoke).not.toHaveBeenCalled();
            switcher.commit();
            expect(await activation).toMatchObject({ ok: true });
            expect(host.invoke.mock.calls.filter(([command]) => command === 'desktop_app_window_open')).toEqual([['desktop_app_window_open', { record: expect.objectContaining({
                windowId: opened.windowId, selectedAddress: expect.objectContaining({ kind: 'paneTab', scopeId, tabKey }),
            }) }]]);

            storage.setState({ settingsScope: storage.getState().profileScope,
                settings: { ...storage.getState().settings, sessionListHiddenTagIdsWhileRecording: { 'home-a': ['private'] } } });
            storage.getState().setSessionTagAssignmentsOptimistic('home-a', 'a', ['private']);
            setScreenSharingPrivacyActive(true);
            expect(readRecentPlaces(state, catalog)).toEqual([]);
        } finally { host.events.get('desktopAppWindow://records')?.([]); dispose(); host.invoke.mockReset(); }
    });

    it('captures another window once and focuses it only on commitment', async () => {
        host.invoke.mockImplementation(async (command: string, args?: { record?: { windowId: string } }) => {
            if (command === 'desktop_app_window_restore') return [];
            if (command === 'desktop_app_window_placement') return { frame: null, previousFrame: null, workArea: null };
            if (command === 'desktop_app_window_open') return { windowId: args!.record!.windowId, ready: true, reused: false };
        });
        let state = createWorkspaceState(tab('a'));
        const dispose = registerDesktopAppWindowWorkspace({ windowId: 'main', layoutId: 'main', scope: { serverId: 'home-a', accountId: 'alice' },
            getState: () => state, dispatch: action => { state = reduceWorkspaceState(state, action); }, catalog,
            activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        try {
            const opened = await openDesktopAppWindow({ chrome: 'full', target: { kind: 'session', serverId: 'home-a', accountId: 'alice', sessionId: 'remote' } });
            expect(opened.status).toBe('opened');
            const places = readRecentPlaces(state, catalog);
            if (!('windowId' in opened)) throw new Error('Expected an opened window');
            expect(places[1].id).toBe(`window:${opened.windowId}`);
            expect(places[1].request.input).toEqual({ windowId: opened.windowId });
            host.invoke.mockClear();
            let activation: Promise<unknown> | undefined;
            const switcher = createRecentPlacesSwitcher({ read: () => places, restoreFocus: () => {}, activate: place => {
                const input = place.request.input as { windowId: string };
                activation = focusDesktopAppWindow(input.windowId, { serverId: 'home-a', accountId: 'alice' });
            } });
            switcher.cycle(1);
            expect(host.invoke).not.toHaveBeenCalled();
            switcher.commit();
            expect(await activation).toBe(true);
            expect(host.invoke.mock.calls).toEqual([['desktop_app_window_open', { record: expect.objectContaining({ windowId: opened.windowId }) }]]);
        } finally { host.events.get('desktopAppWindow://records')?.([]); dispose(); host.invoke.mockReset(); }
    });
});
