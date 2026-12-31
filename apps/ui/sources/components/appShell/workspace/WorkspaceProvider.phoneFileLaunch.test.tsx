/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import type { DestinationRef } from '../destinations/compactAppDestinationCatalog';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';

const boundary = vi.hoisted(() => ({
    width: 390,
    params: {} as Record<string, string>,
    navigationRef: { isReady: () => false, getCurrentRoute: () => undefined },
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => {
    const window = () => ({ width: boundary.width, height: 844, scale: 1, fontScale: 1 });
    return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
        Dimensions: { get: window, addEventListener: () => ({ remove() {} }) },
        useWindowDimensions: window,
    });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
// Expo keeps the route the browser opened; the workspace leads it from there.
vi.mock('expo-router/build/hooks/useNavigationContainerRef', () => ({
    useNavigationContainerRef: () => boundary.navigationRef,
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/held', params: () => boundary.params, segments: ['session', '[id]'],
}).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { clearPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
const { hrefForDestinationRef, resolveCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
const { WorkspaceProvider } = await import('./WorkspaceProvider');
const { WorkspaceDestinationBody } = await import('./WorkspaceDestinationBody');
const { DestinationInstanceContext } = await import('./destinationInstanceContext');
const { createWorkspaceState } = await import('./workspaceState');
const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('./workspacePersistence');
const initialStorage = storage.getState();
const scope = { serverId: 'home-a', accountId: 'alice' };
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
const file = { details: 'file', path: 'prices.xlsx', fileOpenAs: 'preview' };
const sessionPath = '/session/held';
const detailsPath = `${sessionPath}/details`;
const fileAddress = `${sessionPath}?${new URLSearchParams({ serverId: scope.serverId, right: 'files', ...file })}`;

const savedFile: DestinationRef = { kind: 'sessionDetails', params: { id: 'held', serverId: scope.serverId, ...file } };
const savedChat: DestinationRef = { kind: 'session', params: { id: 'held', serverId: scope.serverId } };
const savedSessions: DestinationRef = { kind: 'sessions', params: {} };

beforeEach(async () => {
    clearPersistenceStorage();
    installHomeGovernanceBoundaries(homes);
    await homes.addHome({ name: 'Home', serverUrl: 'https://home-a', accountId: null });
    storage.setState({ ...initialStorage, profileScope: scope, settingsScope: scope, isDataReady: true }, true);
});
afterEach(async () => {
    standardCleanup();
    for (const key of Object.keys(workspaceLayoutsState.readAll())) workspaceLayoutsState.remove(key);
    await homes.reset();
    storage.setState(initialStorage, true);
});

/** The focused tab's page through its real body, which reports to the launch curtain which address it draws. */
function FocusedPage({ workspace }: Readonly<{ workspace: WorkspaceNavigationContextValue }>) {
    const { state } = workspace;
    const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
    const pathname = hrefForDestinationRef(catalog, tab.target)?.split('?')[0] ?? '/';
    const value = React.useMemo(() => ({ tabId: tab.id, ref: tab.target, pathname, focused: true, visible: true, isFocused: () => true }), [pathname, tab]);
    return <DestinationInstanceContext.Provider value={value}>
        {React.createElement('FocusedPage', { target: tab.target, pathname })}
        {workspace.active && <WorkspaceDestinationBody target={tab.target} pathname={pathname}
            renderSession={() => null} renderSessionDetails={() => null} />}
    </DestinationInstanceContext.Provider>;
}

it.each([
    { name: 'a phone that never opened the file', width: 390, saved: null, address: fileAddress, expectedPath: sessionPath },
    { name: 'a phone that has the file open in a tab', width: 390, saved: savedFile, address: fileAddress, expectedPath: detailsPath },
    { name: 'a phone that has another page open', width: 390, saved: savedSessions, address: fileAddress, expectedPath: detailsPath },
    { name: 'a wide window that has the file open in a tab', width: 1440, saved: savedFile, address: fileAddress, expectedPath: sessionPath },
    { name: 'a phone with the Session chat saved', width: 390, saved: savedChat, address: fileAddress, expectedPath: detailsPath },
    { name: 'a phone opening the plain Session address', width: 390, saved: savedChat, address: sessionPath, expectedPath: sessionPath },
])('releases the launch curtain on $name', async ({ width, saved, address, expectedPath }) => {
    boundary.width = width;
    const phone = width === 390;
    if (saved) workspaceLayoutsState.set(workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), serializeWorkspaceLayout(createWorkspaceState({
        id: 'saved', pinned: false, preview: false, target: saved,
    })));
    window.history.replaceState(null, '', address);
    boundary.params = { id: 'held', ...Object.fromEntries(new URLSearchParams(window.location.search)) };
    const launch = startTestLaunchCurtain();
    try {
        const screen = await renderScreen(<>
            <WorkspaceProvider enabled={!phone} phone={phone} waitForLaunchBody catalog={catalog}>
                {workspace => <FocusedPage workspace={workspace} />}
            </WorkspaceProvider>
            <CurtainProbe />
        </>);
        try {
            await act(async () => { launch.releaseShell(); });
            await launch.paint();
            const page = screen.root.findByType('FocusedPage').props;
            expect(page.pathname).toBe(expectedPath);
            if (address === fileAddress) expect(page.target.params).toMatchObject(file);
            expect(window.location.pathname + window.location.search).toBe(address);
            expect(screen.root.findByType('CurtainProbe').props.state).toBe('leaving');
        } finally {
            await screen.unmount();
        }
    } finally {
        launch.dispose();
        window.history.replaceState(null, '', '/');
    }
});
