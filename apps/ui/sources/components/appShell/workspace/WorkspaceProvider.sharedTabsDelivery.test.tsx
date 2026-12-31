import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { decodeBase64StoredJsonContentEnvelope, encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { t } from '@/text';
import type { SharedWorkspaceTabs } from './workspaceSyncedTabs';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';

// Expo is the navigator boundary; the workspace owner, Account sync and KV transport stay real.
const route = vi.hoisted(() => ({ pathname: '/', params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: () => route.pathname, params: () => route.params,
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in workspace restore test'); },
}));

// Keep the cockpit router and focus real. Browser history and the native tab view are test-renderer boundaries.
// The cockpit imports the `@react-navigation` ids (the setup mocks `@react-navigation/native` by default), so those
// ids carry the boundary; Router's own `expo-router/build/react-navigation` copies carry the same one.
vi.mock('@react-navigation/native', async importOriginal => {
    const navigation = await importOriginal<typeof import('@react-navigation/native')>();
    return { ...navigation, NavigationContainer: ({ theme, children, onStateChange }:
        React.ComponentProps<typeof navigation.NavigationContainer>) => (
        <navigation.BaseNavigationContainer theme={theme ?? navigation.DefaultTheme} onStateChange={onStateChange}>
            {children}
        </navigation.BaseNavigationContainer>
    ) };
});
vi.mock('expo-router/build/react-navigation/native/index', async importOriginal => {
    // Router's copy publishes the same module; its bundled types leave the container out.
    const navigation = await importOriginal<typeof import('@react-navigation/native')>();
    return { ...navigation, NavigationContainer: ({ theme, children, onStateChange }:
        React.ComponentProps<typeof navigation.NavigationContainer>) => (
        <navigation.BaseNavigationContainer theme={theme ?? navigation.DefaultTheme} onStateChange={onStateChange}>
            {children}
        </navigation.BaseNavigationContainer>
    ) };
});
vi.mock('@react-navigation/bottom-tabs', () => ({
    BottomTabView: ({ state, descriptors, navigation, tabBar }: Readonly<{
        state: { index: number; routes: readonly { key: string }[] };
        descriptors: Readonly<Record<string, { render: () => React.ReactNode }>>;
        navigation: unknown;
        tabBar: (props: object) => React.ReactNode;
    }>) => <>{descriptors[state.routes[state.index].key].render()}{tabBar({ state, descriptors, navigation })}</>,
}));
vi.mock('expo-router/build/react-navigation/bottom-tabs/index', () => ({
    BottomTabView: ({ state, descriptors, navigation, tabBar }: Readonly<{
        state: { index: number; routes: readonly { key: string }[] };
        descriptors: Readonly<Record<string, { render: () => React.ReactNode }>>;
        navigation: unknown;
        tabBar: (props: object) => React.ReactNode;
    }>) => <>{descriptors[state.routes[state.index].key].render()}{tabBar({ state, descriptors, navigation })}</>,
}));

// The network harness replaces HTTP, Socket.IO and OS credential custody.
const homes = await createConcurrentCacheNetworkHarness('workspace-shared-tabs-delivery');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { dispatchKvBatchUpdate } = await import('@/sync/engine/socket/kvUpdateDispatcher');
const { resolveCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
const { WorkspaceProvider } = await import('./WorkspaceProvider');
const { PhoneOpenTabsRail } = await import('./PhoneOpenTabsRail');
const { useOptionalWorkspaceNavigation, useWorkspaceTabSyncStatus } = await import('./WorkspaceNavigationContext');

const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });
const sharedRecord = (pageId: string): SharedWorkspaceTabs => ({ v: 1,
    tabsById: { peer: { id: 'peer', target: { kind: 'settings', params: { pageId } }, pinned: true } }, order: ['peer'], pairs: [] });

const published: WorkspaceNavigationContextValue[] = [];
const tabStatuses: string[] = [];
function TabStatusConsumer() {
    tabStatuses.push(useWorkspaceTabSyncStatus());
    return null;
}
function NavigationConsumer() {
    const navigation = useOptionalWorkspaceNavigation();
    if (navigation) published.push(navigation);
    return null;
}

describe('workspace navigation delivery of shared tab records', () => {
    beforeEach(async () => {
        published.length = 0;
        tabStatuses.length = 0;
        route.pathname = '/';
        route.params = {};
        await homes.reset();
        await homes.startFocused();
    });
    afterEach(async () => { await standardCleanup(); await homes.cleanup(); });
    afterAll(async () => { await homes.dispose(); });

    it('keeps the navigation value when a peer record leaves this window unchanged', async () => {
        const credentials = { token: homes.homeA.token };
        let stored = sharedRecord('appearance');
        let version = 1;
        let reads = 0;
        let held: ReturnType<typeof createDeferred<void>> | undefined;
        const keyPath = '/v1/kv/bulk';
        homes.setResponder(async input => {
            if (new URL(String(input)).pathname !== keyPath) return null;
            reads++;
            await held?.promise;
            return Response.json({ values: [{ key: 'workspace:tabs:v1', value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: stored }), version }] });
        });
        await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <WorkspaceProvider enabled catalog={catalog}><NavigationConsumer /><TabStatusConsumer /></WorkspaceProvider>
        </InjectedAuthProvider>);
        const latest = () => published[published.length - 1];
        await vi.waitFor(() => {
            expect(latest()?.state.tabs.peer?.target.params.pageId).toBe('appearance');
            expect(tabStatuses.at(-1)).toBe('synced');
        });
        const settled = latest();
        const settledCommits = published.length;

        // Another window navigates inside the shared tab. This window keeps its mounted destination.
        stored = sharedRecord('account'); version++;
        held = createDeferred<void>();
        const readsBefore = reads;
        await act(async () => { await dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version }] },
            credentials, shouldContinue: () => true }); });
        try {
            await vi.waitFor(() => expect(reads).toBe(readsBefore + 1));
            expect(tabStatuses.at(-1)).toBe('pending');
            expect(latest()).toBe(settled);
        } finally {
            await act(async () => { held?.resolve(); });
        }
        await vi.waitFor(() => expect(tabStatuses.at(-1)).toBe('synced'));

        expect(latest().state).toBe(settled.state);
        expect(latest()).toBe(settled);
        expect(published).toHaveLength(settledCommits);
    });

    it('keeps the phone rail synced through local tab edits until a socket gap or failed upload', async () => {
        route.pathname = '/settings/appearance';
        const credentials = { token: homes.homeA.token };
        const key = 'workspace:tabs:v1';
        const initial = sharedRecord('appearance');
        let stored: SharedWorkspaceTabs = { ...initial, order: ['peer', 'project'], tabsById: {
            ...initial.tabsById,
            project: { id: 'project', target: { kind: 'project', params: { workspaceRefId: 'other-project' } }, pinned: true },
        } };
        let version = 1;
        let reads = 0;
        let writes = 0;
        let holdRead = false;
        let rejectWrite = false;
        const reconnectRead = createDeferred<void>();
        const rejectedWrite = createDeferred<void>();
        const reconnectWrite = createDeferred<void>();
        const recoveredWrite = createDeferred<void>();
        let reconnectWriteAfterRead = Infinity;
        let reconnectWriteStarted = false;
        homes.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/kv/bulk') {
                const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
                if (!keys.includes(key)) return null;
                reads++;
                if (holdRead) await reconnectRead.promise;
                return Response.json({ values: [{ key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: stored }), version }] });
            }
            if (path !== '/v1/kv' || init?.method !== 'POST') return null;
            const { mutations } = JSON.parse(String(init.body)) as { mutations: { key: string; value: string }[] };
            const mutation = mutations.find(item => item.key === key);
            if (!mutation) return null;
            writes++;
            if (rejectWrite) {
                await rejectedWrite.promise;
                if (reads > reconnectWriteAfterRead) {
                    reconnectWriteStarted = true;
                    await reconnectWrite.promise;
                }
                return Response.json({ error: 'unavailable' }, { status: 500 });
            }
            if (writes > 3) await recoveredWrite.promise;
            const envelope = decodeBase64StoredJsonContentEnvelope(mutation.value);
            if (envelope?.t !== 'plain') throw new Error('Expected the plain Account envelope');
            stored = envelope.v as SharedWorkspaceTabs;
            return Response.json({ success: true, results: [{ key, version: ++version }] });
        });

        const railCommits: boolean[] = [];
        let screen: RenderScreenResult | undefined;
        const markVisible = () => (screen?.root.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityLabel === t('phoneNav.rail.syncedA11y')).length ?? 0) > 0;
        const navigation = () => published.at(-1)!;
        const ownTab = () => Object.values(navigation().state.tabs).find(tab => tab.target.params.workspaceRefId === 'shop');
        const open = async () => {
            await act(async () => { expect(navigation().phone?.openHref('/projects/shop', 'newTab')).toBe(true); });
            await vi.waitFor(() => expect(ownTab()).toBeDefined());
        };
        screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <WorkspaceProvider enabled={false} phone catalog={catalog}>
                <NavigationConsumer />
                <TabStatusConsumer />
                <React.Profiler id="phone-tabs-rail" onRender={() => { if (screen) railCommits.push(markVisible()); }}>
                    <PhoneOpenTabsRail />
                </React.Profiler>
            </WorkspaceProvider>
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(markVisible()).toBe(true));

            const beforeOpen = railCommits.length;
            await open();
            await vi.waitFor(() => expect(writes).toBe(1));
            expect(railCommits.slice(beforeOpen)).toContain(true);
            expect(railCommits.slice(beforeOpen)).not.toContain(false);

            const beforeClose = railCommits.length;
            await act(async () => { navigation().phone?.closeTab(ownTab()!.id); });
            await vi.waitFor(() => expect(ownTab()).toBeUndefined());
            await vi.waitFor(() => expect(writes).toBe(2));
            expect(railCommits.slice(beforeClose)).toContain(true);
            expect(railCommits.slice(beforeClose)).not.toContain(false);

            const socket = homes.socket(homes.homeA);
            holdRead = true;
            const beforeConnect = reads;
            await act(async () => { socket.trigger('disconnect', 'transport close'); });
            expect(markVisible()).toBe(false);
            expect(screen.findByTestId('phone-open-tabs-rail')).not.toBeNull();
            await act(async () => { socket.trigger('connect'); });
            await vi.waitFor(() => expect(reads).toBe(beforeConnect + 1));
            expect(markVisible()).toBe(false);
            await act(async () => { reconnectRead.resolve(); });
            await vi.waitFor(() => expect(markVisible()).toBe(true));

            rejectWrite = true;
            await open();
            await vi.waitFor(() => expect(writes).toBe(3));
            expect(markVisible()).toBe(true);
            await act(async () => { rejectedWrite.resolve(); });
            await vi.waitFor(() => expect(tabStatuses.at(-1)).toBe('unavailable'));
            expect(markVisible()).toBe(false);

            const beforeSecondOpen = railCommits.length;
            await act(async () => { expect(navigation().phone?.openHref('/projects/second-shop', 'newTab')).toBe(true); });
            await vi.waitFor(() => expect(Object.values(navigation().state.tabs)
                .some(tab => tab.target.params.workspaceRefId === 'second-shop')).toBe(true));
            expect.soft(tabStatuses.at(-1), 'another edit cannot clear an upload failure').toBe('unavailable');
            expect.soft(railCommits.slice(beforeSecondOpen)).not.toContain(true);

            reconnectWriteAfterRead = reads;
            const afterSecondOpen = railCommits.length;
            await act(async () => { socket.trigger('disconnect', 'transport close'); });
            await act(async () => { socket.trigger('connect'); });
            // The refresh completed and the next upload is still held at the transport.
            await vi.waitFor(() => expect(reconnectWriteStarted).toBe(true), { timeout: 10_000 });
            expect.soft(tabStatuses.at(-1), 'a successful reconnect read cannot clear an upload failure').toBe('unavailable');
            expect.soft(railCommits.slice(afterSecondOpen)).not.toContain(true);
            await act(async () => { reconnectWrite.resolve(); });
            await vi.waitFor(() => expect(tabStatuses.at(-1)).toBe('unavailable'));

            rejectWrite = false;
            const failedWrites = writes;
            await vi.waitFor(() => expect(writes).toBeGreaterThan(failedWrites), { timeout: 10_000 });
            expect(markVisible()).toBe(false);
            await act(async () => { recoveredWrite.resolve(); });
            await vi.waitFor(() => {
                expect(markVisible()).toBe(true);
                expect(Object.values(stored.tabsById).map(tab => tab.target.params.workspaceRefId))
                    .toEqual(expect.arrayContaining(['shop', 'second-shop']));
            });
        } finally {
            await screen.unmount();
            screen = undefined;
            reconnectRead.resolve();
            rejectedWrite.resolve();
            reconnectWrite.resolve();
            recoveredWrite.resolve();
        }
    });

    it.each([
        { name: 'the same Project page', pathname: '/projects/shop', params: { workspaceRefId: 'shop' },
            saved: { kind: 'project', params: { workspaceRefId: 'shop' } } },
        { name: 'the same Project on another page', pathname: '/projects/shop', params: { workspaceRefId: 'shop' },
            saved: { kind: 'project', params: { workspaceRefId: 'shop', pageId: 'code' } } },
        { name: 'the same Settings page', pathname: '/settings/account', params: {},
            saved: { kind: 'settings', params: { pageId: 'account' } } },
    ])('keeps one tab when a cold address meets a late shared tab with $name', async ({ pathname, params, saved }) => {
        route.pathname = pathname;
        route.params = params as typeof route.params;
        const other = { id: 'other', target: { kind: 'project', params: { workspaceRefId: 'other-project' } }, pinned: false };
        const record: SharedWorkspaceTabs = { v: 1, tabsById: { saved: { id: 'saved', target: saved as typeof other.target, pinned: true }, other },
            order: ['saved', 'other'], pairs: [] };
        const pending = createDeferred<void>();
        homes.setResponder(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            if (!keys.includes('workspace:tabs:v1')) return Response.json({ values: [] });
            await pending.promise;
            return Response.json({ values: [{ key: 'workspace:tabs:v1', value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 1 }] });
        });
        await renderScreen(<InjectedAuthProvider credentials={{ token: homes.homeA.token }}>
            <WorkspaceProvider enabled catalog={catalog}><NavigationConsumer /></WorkspaceProvider>
        </InjectedAuthProvider>);
        const latest = () => published.at(-1)!;
        const active = () => latest().state.groups[latest().state.focusedGroupId].activeTabId;
        await vi.waitFor(() => expect(latest()?.active).toBe(true));
        const first = active();
        const shown = latest().state.tabs[first].target;
        expect(shown.kind).toBe(saved.kind);

        await act(async () => pending.resolve());
        await vi.waitFor(() => expect(latest().state.tabs.other).toBeDefined());

        expect(latest().state.groups[latest().state.focusedGroupId].tabIds).toEqual([first, 'other']);
        expect(active()).toBe(first);
        expect(latest().state.tabs[first]).toMatchObject({ target: shown, pinned: true, preview: false });
    });

    it.each([
        { name: 'before the shared record arrives', when: 'before' },
        { name: 'after the shared record arrives', when: 'after' },
        { name: 'on a different Session from the shared record', when: 'different' },
        { name: 'in a second pane', when: 'split' },
    ] as const)('opens a Session $name', async ({ when }) => {
        const { useNavigateToSession } = await import('@/hooks/session/useNavigateToSession');
        const home = homes.homeA;
        const sessionId = 'shared-session';
        const otherSessionId = 'different-session';
        homes.setSessions(home, [homes.session({ id: sessionId }), homes.session({ id: otherSessionId })]);
        route.pathname = '/settings/appearance';
        const peer = { id: 'peer-project', pinned: false, target: { kind: 'project', params: { workspaceRefId: 'peer-shop' } } };
        const saved = { id: 'saved-session-tab', pinned: true,
            target: { kind: 'session', params: { id: sessionId, serverId: home.id } } };
        const record: SharedWorkspaceTabs = { v: 1, tabsById: { [saved.id]: saved, [peer.id]: peer },
            order: [peer.id, saved.id], pairs: [] };
        const key = 'workspace:tabs:v1';
        const pending = createDeferred<void>();
        const writes: SharedWorkspaceTabs[] = [];
        homes.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/kv' && init?.method === 'POST') {
                const { mutations } = JSON.parse(String(init.body)) as { mutations: { key: string; value: string }[] };
                const mutation = mutations.find(item => item.key === key);
                if (!mutation) return null;
                const envelope = decodeBase64StoredJsonContentEnvelope(mutation.value);
                if (envelope?.t !== 'plain') throw new Error('Expected the plain Account envelope');
                writes.push(envelope.v as SharedWorkspaceTabs);
                return Response.json({ success: true, results: [{ key, version: 9 + writes.length }] });
            }
            if (path !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            if (!keys.includes(key)) return null;
            await pending.promise;
            return Response.json({ values: [{ key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 9 }] });
        });
        let openSession: ReturnType<typeof useNavigateToSession> | undefined;
        function SessionListOpen() {
            openSession = useNavigateToSession();
            return null;
        }
        try {
            await renderScreen(<InjectedAuthProvider credentials={{ token: home.token }}>
                <WorkspaceProvider enabled={when === 'split'} phone={when !== 'split'} catalog={catalog}>
                    <NavigationConsumer />
                    <TabStatusConsumer />
                    <SessionListOpen />
                </WorkspaceProvider>
            </InjectedAuthProvider>);
            const navigation = () => published.at(-1)!;
            const focused = () => navigation().state.groups[navigation().state.focusedGroupId];
            const active = () => navigation().state.tabs[focused().activeTabId];
            const open = async (id: string) => {
                await act(async () => { await openSession!(id, { serverId: home.id }); });
                await vi.waitFor(() => expect(active().target.params.id).toBe(id));
                return active();
            };
            const arrive = async () => {
                await act(async () => pending.resolve());
                await vi.waitFor(() => expect(navigation().state.tabs[peer.id]).toBeDefined());
                await vi.waitFor(() => expect(tabStatuses.at(-1)).toBe('synced'));
            };
            await vi.waitFor(() => expect(navigation()?.active).toBe(true));
            const sessionTabs = () => Object.values(navigation().state.tabs).filter(tab => tab.target.params.id === sessionId);
            const href = '/session/' + sessionId + '?serverId=' + encodeURIComponent(home.id);
            if (when === 'different') {
                const preview = await open(otherSessionId);
                await arrive();
                expect(active()).toBe(preview);
                expect(preview.preview).toBe(true);
                expect(sessionTabs().map(tab => tab.id)).toEqual([saved.id]);
                expect(writes).toEqual([]);
                return;
            }

            let shown;
            if (when === 'before') {
                shown = await open(sessionId);
                expect(shown.preview).toBe(true);
                await arrive();
            } else {
                await arrive();
                shown = await open(sessionId);
                expect(shown.id).toBe(saved.id);
            }
            expect(sessionTabs().map(tab => tab.id)).toEqual([shown.id]);
            expect(active()).toMatchObject({ id: shown.id, target: shown.target, pinned: true, preview: false });
            expect(focused().tabIds.filter(id => id === peer.id || id === shown.id)).toEqual([peer.id, shown.id]);
            expect(writes).toEqual([]);

            if (when === 'before') {
                await act(async () => { expect(navigation().phone?.openHref(href, 'newTab')).toBe(true); });
                const deliberate = active();
                expect(deliberate.preview).toBe(false);
                expect(sessionTabs().map(tab => tab.id)).toEqual([shown.id, deliberate.id]);
                await vi.waitFor(() => expect(writes).toHaveLength(1), { timeout: 10_000 });
                expect(writes[0].order).toEqual([peer.id, saved.id, deliberate.id]);
                expect(writes[0].tabsById[saved.id]).toEqual(saved);
            } else if (when === 'split') {
                await act(async () => {
                    expect(navigation().openHref(href, { mode: 'splitRight',
                        availableSizePx: 1200, minimumFirstSizePx: 320, minimumSecondSizePx: 320 })).toBe(true);
                });
                await vi.waitFor(() => expect(writes).toHaveLength(1), { timeout: 10_000 });
                expect(Object.values(navigation().state.groups).map(group => navigation().state.tabs[group.activeTabId].target.params.id))
                    .toEqual([sessionId, sessionId]);
                expect(sessionTabs()).toHaveLength(2);
            }
        } finally {
            pending.resolve();
        }
    });

    it('applies pointer and keyboard file-tab drops to the mounted Workspace strips', async () => {
        const { EntityDragDropLayerProvider } = await import('@/components/ui/treeDragDrop/entityDragDropHooks');
        const { createEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop/entityDragDropRuntime');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const { buildWorkspaceFileLink } = await import('@/utils/url/sessionFileDeepLink');
        const { resolveDestinationRefFromHref } = await import('../destinations/compactAppDestinationCatalog');
        const { WorkspaceGroupTabs } = await import('./titleBar/WorkspaceGroupTabs');
        const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('./workspacePersistence');
        const { createWorkspaceState, reduceWorkspaceState } = await import('./workspaceState');
        const { projectWorkspaceSharedTabs } = await import('./workspaceSyncedTabs');
        const home = homes.homeA;
        const credentials = { token: home.token };
        const scope = getActiveServerAccountScope()!;
        const sessionId = 'file-tabs-session';
        homes.setSessions(home, [homes.session({ id: sessionId })]);
        const file = (id: string, preview = false) => ({ id, preview, pinned: false,
            target: resolveDestinationRefFromHref(catalog, buildWorkspaceFileLink({
                target: { kind: 'session', sessionId, serverId: home.id }, path: `${id}.txt`,
            }))!,
        });
        let layout = createWorkspaceState({ id: 'sessions', target: { kind: 'sessions', params: {} }, pinned: false, preview: false });
        const left = layout.focusedGroupId;
        const right = 'group:right';
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: left, tab: file('alpha') });
        layout = reduceWorkspaceState(layout, { type: 'splitTab', tabId: 'alpha', sourceGroupId: left,
            targetGroupId: left, newGroupId: right, axis: 'row', placement: 'after', availableSizePx: 1440,
            minimumFirstSizePx: 420, minimumSecondSizePx: 420 });
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: left, tab: file('charlie') });
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: right, tab: file('delta') });
        layout = reduceWorkspaceState(layout, { type: 'activateTab', groupId: left, tabId: 'sessions' });
        workspaceLayoutsState.set(workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), serializeWorkspaceLayout(layout));
        const record = projectWorkspaceSharedTabs(layout);
        homes.setResponder(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            return Response.json({ values: keys.includes('workspace:tabs:v1') ? [{ key: 'workspace:tabs:v1',
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 1 }] : [] });
        });
        const runtime = createEntityDragDropRuntime();
        const safe = (group: string) => group.replace(':', '_');
        const latest = () => published.at(-1)!;
        const mount = () => renderScreen(<InjectedAuthProvider credentials={credentials}>
            <WorkspaceProvider enabled catalog={catalog}>{workspace => <EntityDragDropLayerProvider runtime={runtime} layer={0}>
                <NavigationConsumer />
                <TabStatusConsumer />
                {Object.values(workspace.state.groups).map(group => <WorkspaceGroupTabs key={group.id} workspace={workspace}
                    group={group} catalog={catalog} placement="bar" focused={group.id === workspace.state.focusedGroupId} />)}
            </EntityDragDropLayerProvider>}</WorkspaceProvider>
        </InjectedAuthProvider>, {
            createNodeMock: node => {
                const id = String(node.props.testID ?? '');
                if (id.startsWith('workspace-tabs-')) return { getBoundingClientRect: () => ({
                    x: id === `workspace-tabs-${safe(right)}` ? 720 : 0, y: 0, width: 720, height: 40,
                }) };
                if (!id.startsWith('document-tab-entity-')) return null;
                const tabId = id.slice('document-tab-entity-'.length);
                return { getBoundingClientRect: () => {
                    const group = Object.values(latest().state.groups).find(item => item.tabIds.includes(tabId));
                    return { x: (group?.id === right ? 720 : 0) + (group?.tabIds.indexOf(tabId) ?? 0) * 100,
                        y: 0, width: 96, height: 40 };
                } };
            },
        });
        const screen = await mount();
        const shown = (group: string) => screen.findHostByTestId(`workspace-tabs-${safe(group)}`)!.findAll(node =>
            typeof node.type === 'string' && String(node.props.testID).startsWith('document-tab-entity-'))
            .map(node => String(node.props.testID).slice('document-tab-entity-'.length));
        await vi.waitFor(() => {
            expect(latest()?.active).toBe(true);
            expect(tabStatuses.at(-1)).toBe('synced');
            expect(shown(left)).toEqual(['sessions', 'charlie']);
            expect(shown(right)).toEqual(['alpha', 'delta']);
        });
        const sourceId = (group: string, tab: string) => JSON.stringify(['document-tab', `workspace-tabs:${group}`, tab, 'source']);
        const pointerDrop = async (group: string, tab: string, x: number, anchor?: string) => {
            const source = sourceId(group, tab);
            await act(async () => {
                const carry = runtime.begin(source, 'pointer');
                expect(carry).not.toBeNull();
                carry!.move({ x, y: 20 });
            });
            expect(screen.findHostByTestId(anchor ? `document-tab-drop-before-${anchor}` : 'document-tab-drop-slot')).not.toBeNull();
            await act(async () => { expect(await runtime.release()).toEqual({ status: 'applied' }); });
        };
        await pointerDrop(left, 'charlie', 840, 'delta');
        expect(shown(left)).toEqual(['sessions']);
        expect(shown(right)).toEqual(['alpha', 'charlie', 'delta']);
        await pointerDrop(right, 'delta', 740, 'alpha');
        expect(shown(right)).toEqual(['delta', 'alpha', 'charlie']);
        await pointerDrop(right, 'delta', 940, 'charlie');
        expect(shown(right)).toEqual(['alpha', 'delta', 'charlie']);
        await pointerDrop(right, 'delta', 1260);
        expect(shown(right)).toEqual(['alpha', 'charlie', 'delta']);

        await act(async () => {
            const source = sourceId(right, 'delta');
            const carry = runtime.begin(source, 'keyboard');
            expect(carry).not.toBeNull();
            const destination = runtime.getDestinations(source).find(candidate =>
                candidate.targetId === JSON.stringify(['document-tab', `workspace-tabs:${right}`, 'alpha', 'target']));
            expect(destination?.admission.status).toBe('allowed');
            carry!.choose(destination!.targetId, destination!.destination);
            expect(await carry!.release()).toEqual({ status: 'applied' });
        });
        expect(shown(right)).toEqual(['delta', 'alpha', 'charlie']);

        await act(async () => {
            latest().dispatch({ type: 'setPinned', tabId: 'delta', pinned: true });
            latest().dispatch({ type: 'openTab', groupId: left, tab: file('preview', true) });
        });
        expect(shown(left)).toEqual(['sessions', 'preview']);
        await pointerDrop(right, 'charlie', 840, 'alpha');
        expect(shown(right)).toEqual(['delta', 'charlie', 'alpha']);
        await pointerDrop(left, 'preview', 840, 'charlie');
        expect(shown(left)).toEqual(['sessions']);
        expect(shown(right)).toEqual(['delta', 'preview', 'charlie', 'alpha']);
        expect(latest().state.tabs.preview.preview).toBe(false);
    });

    it.each(['a cold address', 'a list open'] as const)('keeps the Session cockpit from %s through delayed Account tab restore at 390 px', async entry => {
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const { DefaultTheme, ThemeProvider } = await import('expo-router/build/react-navigation/native/index');
        const { WorkspaceShell } = await import('./WorkspaceShell');
        await import('@/components/sessions/shell/SessionDestinationBody');
        // The hosted Session scope and the Session body are demand-loaded edges; load them before the case's own clock runs.
        await import('@/components/sessions/viewer/SessionViewerDestinationScope');
        await import('@/components/sessions/shell/SessionView');
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { ComposerKeyboardScaffold } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold');
        const { SessionAuthoringComposer } = await import('@/components/sessions/authoring/SessionAuthoringComposer');
        const { AppPaneProvider } = await import('../panes/AppPaneProvider');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const { MobileBottomChromeHost } = await import('@/components/navigation/mobile/chrome/MobileBottomChromeHost');
        const sessionId = 'cold-session';
        const home = homes.homeA;
        const credentials = { token: home.token };
        if (entry === 'a cold address') {
            route.pathname = '/session/' + sessionId;
            route.params = { id: sessionId, serverId: home.id };
        } else {
            route.pathname = '/settings/appearance';
        }
        homes.setSessions(home, [
            homes.session({ id: sessionId, active: true, activeAt: Date.now() }),
            homes.session({ id: 'other-session' }),
        ]);
        homes.storage.setState(state => ({
            settings: { ...state.settings, mobileWorkspaceExperienceV1: 'cockpit' },
        }));
        const saved = { id: 'saved-session-tab', target: { kind: 'session', params: { id: sessionId, serverId: home.id } }, pinned: true };
        const other = { id: 'other-session-tab', target: { kind: 'session', params: { id: 'other-session', serverId: home.id } }, pinned: false };
        const record: SharedWorkspaceTabs = { v: 1, tabsById: { [saved.id]: saved, [other.id]: other },
            order: [other.id, saved.id], pairs: [[other.id, saved.id]] };
        const viewport = { x: 0, y: 0, width: 390, height: 844 };
        const phoneBarHeight = 56;
        const composerHeight = 64;
        const pending = createDeferred<void>();
        homes.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === `/v2/sessions/${sessionId}/messages` || path === `/v1/sessions/${sessionId}/messages`) {
                return Response.json({ messages: [], hasMore: false });
            }
            if (path !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            if (!keys.includes('workspace:tabs:v1')) return Response.json({ values: [] });
            await pending.promise;
            return Response.json({ values: [{ key: 'workspace:tabs:v1', value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 1 }] });
        });
        const { useNavigateToSession } = await import('@/hooks/session/useNavigateToSession');
        let openSession: ReturnType<typeof useNavigateToSession> | undefined;
        function SessionListOpen() {
            openSession = useNavigateToSession();
            return null;
        }
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <ThemeProvider value={DefaultTheme}><AppPaneProvider><MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
                    <WorkspaceProvider enabled={false} phone catalog={catalog}>
                        <NavigationConsumer />
                        <SessionListOpen />
                        <WorkspaceShell catalog={catalog} />
                        <MobileBottomChromeHost />
                    </WorkspaceProvider>
                </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider></AppPaneProvider></ThemeProvider>
            </InjectedAuthProvider>, {
                createNodeMock: node => node.props.testID === 'mobile-bottom-chrome-bar' ? { offsetHeight: phoneBarHeight } : null,
            });
            const latest = () => published.at(-1)!;
            const active = () => latest().state.groups[latest().state.focusedGroupId].activeTabId;
            await vi.waitFor(() => expect(latest().active).toBe(true));
            if (entry === 'a list open') {
                await act(async () => { await openSession!(sessionId, { serverId: home.id }); });
            }
            await vi.waitFor(() => expect(latest().state.tabs[active()].target.params.id).toBe(sessionId));
            const first = active();
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId('split-canvas-host'), 'onLayout', { nativeEvent: { layout: viewport } });
                invokeTestInstanceHandler(screen.findByTestId('split-canvas-content-slot-' + latest().state.focusedGroupId), 'onLayout', { nativeEvent: { layout: viewport } });
            });
            const drawn = () => screen.findHostByTestId('workspace-retained-' + first)!;
            const cockpitHostNodes = (testId: string) => drawn().findAll(node => typeof node.type === 'string'
                && node.props.testID === testId);
            const firstComposer = await vi.waitFor(() => {
                const matches = cockpitHostNodes('agent-input-composer');
                expect(matches).toHaveLength(1);
                return matches[0];
            });
            const input = () => drawn().findByType(SessionAuthoringComposer);
            const draft = 'Keep this draft through tab restore';
            if (entry === 'a list open') {
                await act(async () => {
                    invokeTestInstanceHandler(input(), 'onStateChange', { text: draft, selection: { start: draft.length, end: draft.length } });
                    invokeTestInstanceHandler(input(), 'onChangeText', draft);
                });
                expect(input().props.value).toBe(draft);
            }
            const firstScene = cockpitHostNodes('session-cockpit-scene:chat');
            expect(firstScene).toHaveLength(1);
            // At rest, the footer sits at the bottom of the viewport minus its
            // measured height and the bottom band reserved by the real scaffold.
            const composerTop = () => viewport.height - composerHeight
                - drawn().findByType(ComposerKeyboardScaffold).props.layoutBottomInset!;
            const firstTop = composerTop();
            expect(firstTop).toBe(viewport.height - composerHeight - phoneBarHeight);
            await act(async () => pending.resolve());
            await vi.waitFor(() => expect(latest().state.tabs[other.id]).toBeDefined());
            expect(Object.values(latest().state.tabs).filter(tab => tab.target.params.id === sessionId).map(tab => tab.id)).toEqual([first]);
            expect(active()).toBe(first);
            expect(cockpitHostNodes('session-cockpit-scene:chat')[0]).toBe(firstScene[0]);
            expect(cockpitHostNodes('agent-input-composer')[0]).toBe(firstComposer);
            expect(composerTop()).toBe(firstTop);
            if (entry === 'a list open') expect(input().props.value).toBe(draft);
            expect(latest().state.groups[latest().state.focusedGroupId].tabIds).toEqual([other.id, first]);
            expect(latest().state.tabs[first].pinned).toBe(true);
            expect(latest().state.tabPairs).toEqual([[other.id, first]]);
        } finally {
            pending.resolve();
        }
    });
});
