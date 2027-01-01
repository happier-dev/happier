import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
/** @vitest-environment jsdom */
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';
import { createDeferred, invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createServerAccountConnectionProbeHttpResponse, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

installTokenStorageWebPlatformMocks();
// Only native styling/icons and browser navigation are substituted; Account,
// bootstrap, declaration publication and workspace admission use production owners.
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const navigation = vi.hoisted(() => ({ pathname: '/', replace: vi.fn() }));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', segments: [], router: { replace: navigation.replace } }).module,
    usePathname: () => navigation.pathname,
}));
// The cockpit uses standalone React Navigation. Keep its actual router and
// descriptors, and only supply the platform tab view for the test renderer.
vi.mock('@react-navigation/native', async () => await vi.importActual('@react-navigation/native'));
vi.mock('@react-navigation/bottom-tabs', () => ({
    BottomTabView: ({ state, descriptors, navigation, tabBar }: Readonly<{
        state: { index: number; routes: readonly { key: string }[] };
        descriptors: Readonly<Record<string, { render: () => React.ReactNode }>>;
        navigation: unknown;
        tabBar: (props: object) => React.ReactNode;
    }>) => <>{descriptors[state.routes[state.index].key].render()}{tabBar({ state, descriptors, navigation })}</>,
}));
// The browser Portal host is a DOM element. Test Renderer renders its
// children inline so the real composer can keep its overlays mounted.
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));
vi.mock('react-dom', async importOriginal => {
    const dom = await importOriginal<typeof import('react-dom')>();
    return { ...dom, default: { ...dom, createPortal: (children: React.ReactNode) => children }, createPortal: (children: React.ReactNode) => children };
});
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside this Account restoration journey'); },
}));

vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
}));

await initializeRealAppRuntimeForTests();
const { AuthProvider, InjectedAuthProvider, useAuth } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
const { Home } = await import('@/app/(app)/index');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { WorkspaceRouteEntry } = await import('./createWorkspaceRouteEntry');
const { WorkspaceShellWillHostRoutesContext } = await import('./WorkspaceRouteHostingContext');
const { useOptionalWorkspaceNavigation } = await import('./WorkspaceNavigationContext');
const { storage } = await import('@/sync/domains/state/storage');
const { saveSessionListWarmCacheEntries } = await import('@/sync/domains/state/warmCachePersistence');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { sync } = await import('@/sync/sync');
const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
afterAll(() => vi.unstubAllGlobals());

it('keeps the 390 px launch planet through the lazy gap at /home until Home is presented', async () => {
    navigation.pathname = '/home';
    const previousHref = window.location.href;
    window.history.replaceState(null, '', '/home');
    const { finishLaunchCurtain, holdLaunchCurtain, useMarkLaunchDestinationBodyMounted, useLaunchCurtainState } = await import('@/boot/launchCurtain');
    const { HomeHubLoading } = await import('@/components/hub/HomeHubLoading');
    const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
    const { SessionListSkeletonRows } = await import('@/components/sessions/shell/SessionListSkeletonRows');
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    document.documentElement.classList.add('launch-planet');
    const releaseBoot = holdLaunchCurtain();
    const accountId = 'first-phone-launch';
    const restoration = restoreServerAccountForTest({
        serverUrl: 'https://first-phone-launch.example.test', accountId,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const { credentials } = await restoration;
    await sync.awaitBootstrapForegroundAcquisition();

    function CurtainProbe() {
        return React.createElement('Curtain', { state: useLaunchCurtainState() });
    }
    function PresentedHome() {
        useMarkLaunchDestinationBodyMounted(true, '/home');
        return React.createElement('PresentedHome');
    }
    function BackgroundBody() {
        useMarkLaunchDestinationBodyMounted(true);
        return null;
    }
    const app = (body: React.ReactNode) => <AuthProvider initialCredentials={credentials}>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>{body}</WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
        <CurtainProbe />
    </AuthProvider>;
    const screen = await renderScreen(app(null));
    const readCurtain = () => screen.root.findByType('Curtain').props.state;
    const paint = () => act(async () => {
        for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    try {
        releaseBoot();
        // Expo's lazy route can still be absent for several paints even though the Account is ready.
        await paint();
        expect(readCurtain()).toBe('up');
        await screen.update(app(<HomeHubLoading testID="home-hub.loading" />));
        await paint();
        expect(readCurtain()).toBe('up');
        // The Home route can commit before the retained foreground panel mounts.
        await screen.update(app(<BackgroundBody />));
        await paint();
        expect(readCurtain()).toBe('up');
        await screen.update(app(<PhoneTabNavRowProvider leading={null} trailing={null}>
            <SessionListSkeletonRows />
        </PhoneTabNavRowProvider>));
        await paint();
        expect(readCurtain()).toBe('up');
        await screen.update(app(<PresentedHome />));
        await paint();
        expect(screen.root.findAllByType('PresentedHome')).toHaveLength(1);
        expect(readCurtain()).toBe('leaving');
    } finally {
        await screen.unmount();
        finishLaunchCurtain();
        window.history.replaceState(null, '', previousHref);
        navigation.pathname = '/';
        dimensions.mockRestore();
        await (await restoration).dispose();
    }
});

it('lets the live signed-out route commit its landing before the workspace takes over Home without presenting a temporary Home', async () => {
    const events: string[] = [];
    function Route() {
        const { isAuthenticated } = useAuth();
        const workspaceWillHostHome = React.useContext(WorkspaceShellWillHostRoutesContext);
        React.useLayoutEffect(() => {
            if (!isAuthenticated) return;
            events.push('first arrival');
            if (!workspaceWillHostHome) events.push('temporary Home presented');
        }, [isAuthenticated, workspaceWillHostHome]);
        React.useLayoutEffect(() => () => { events.push('route removed'); }, []);
        return React.createElement('PublicRoute');
    }
    const app = (credentials: Readonly<{ token: string }> | null) => <InjectedAuthProvider credentials={credentials}>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>
            <WorkspaceRouteEntry Body={Route} />
        </WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
    </InjectedAuthProvider>;
    const screen = await renderScreen(app(null));
    try {
        expect(screen.root.findAllByType('PublicRoute')).toHaveLength(1);
        await screen.update(app({ token: 'first-arrival' }));
        expect(events).toEqual(['first arrival', 'route removed']);
        expect(screen.root.findAllByType('PublicRoute')).toHaveLength(0);
    } finally {
        await screen.unmount();
    }
});

it('keeps a link’s question mounted while Home opens under it and while another Home takes its place', async () => {
    const previousHref = window.location.href;
    navigation.pathname = '/join/secret-token';
    window.history.replaceState(null, '', navigation.pathname);
    const restore = (accountId: string) => restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, accountId,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const events: string[] = [];
    function Question() {
        const hosted = useOptionalWorkspaceNavigation(workspace => workspace?.active === true);
        React.useEffect(() => { events.push('asked'); return () => { events.push('removed'); }; }, []);
        return React.createElement('Question', { overHome: hosted });
    }
    const app = (credentials: Readonly<{ token: string }>) => <InjectedAuthProvider credentials={credentials}>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><Question /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
    </InjectedAuthProvider>;
    const overHome = () => screen.root.findByType('Question').props.overHome;
    const first = restore('link-first-home');
    const firstAccount = await first;
    const screen = await renderScreen(app(firstAccount.credentials));
    let secondAccount: typeof firstAccount | undefined;
    try {
        await vi.waitFor(() => expect(overHome()).toBe(true));
        // Render every step of the switch, as the page does, not only its end.
        const switching = restore('link-second-home').then(account => { secondAccount = account; });
        while (!secondAccount) await act(async () => { await Promise.race([switching, new Promise(resolve => setTimeout(resolve, 0))]); });
        await screen.update(app(secondAccount!.credentials));
        await vi.waitFor(() => {
            expect(storage.getState().profileScope?.accountId).toBe('link-second-home');
            expect(overHome()).toBe(true);
        });
        // Signing in on the page itself refreshes the open Home: its Account goes before its data does.
        await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
        expect(storage.getState().isDataReady).toBe(true);
        expect(overHome()).toBe(false);
        await act(async () => { publishAppliedActiveServerRuntimeAvailability(true); });
        await vi.waitFor(() => expect(overHome()).toBe(true));
        expect(events).toEqual(['asked']);
    } finally {
        await screen.unmount();
        window.history.replaceState(null, '', previousHref);
        navigation.pathname = '/';
        await secondAccount?.dispose();
        await firstAccount.dispose();
    }
});

it.each(['cold', 'compact arrival'] as const)('admits the first Account workspace after real Sync restore reaches data-ready (%s)', async arrival => {
    const { WorkspaceShell } = await import('./WorkspaceShell');
    const { registerWorkspaceRouteContext } = await import('./workspaceRouteContext');
    const { AppPaneModalProvider } = await import('../providers/AppPaneModalProvider');
    const { DefaultTheme, ThemeProvider } = await import('expo-router/build/react-navigation/native/index');
    const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
    const { CommandPaletteProvider } = await import('../commandPalette/CommandPaletteProvider');
    registerWorkspaceRouteContext(Object.assign(() => import('@/app/(app)/index'), { keys: () => ['./(app)/index.tsx'] }));
    const compact = arrival === 'compact arrival';
    const previousHref = window.location.href;
    if (!compact) {
        navigation.pathname = '/settings/profile';
        window.history.replaceState(null, '', navigation.pathname);
    }
    const accountId = compact ? 'first-phone-restore' : 'first-shell-restore';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
    const dimensions = compact ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : null;
    const settingsStarted = createDeferred<void>();
    const settings = createDeferred<void>();
    const requests: string[] = [];
    const replace = navigation.replace;
    replace.mockReset();
    const restoration = restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, accountId, credentials,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') {
                settingsStarted.resolve();
                await settings.promise;
                return Response.json({ content: null, version: 0 });
            }
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/friends' || path === '/v1/friends/requests') return Response.json({ friends: [], requests: [] });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    // Core admission waits for Settings/Profile first attempts, independently
    // of the optional encryption capability probe.
    await settingsStarted.promise;
    function WorkspaceRead() {
        const navigation = useOptionalWorkspaceNavigation();
        return <>
            {React.createElement('AdmittedWorkspace', { catalog: navigation?.catalog, accountId: storage.getState().profileScope?.accountId,
                groupId: navigation?.state.focusedGroupId })}
            {compact ? <WorkspaceShell catalog={navigation?.catalog ?? []} /> : null}
        </>;
    }
    const shell = <ThemeProvider value={DefaultTheme}><AppPaneModalProvider><SessionCockpitChromeRegistryProvider>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><MainAppTabStateProvider>
        <CommandPaletteProvider>
        {compact ? <WorkspaceRouteEntry Body={Home} /> : null}
        <WorkspaceRead />
        </CommandPaletteProvider>
    </MainAppTabStateProvider></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
    </SessionCockpitChromeRegistryProvider></AppPaneModalProvider></ThemeProvider>;
    const inlineApp = (published: typeof credentials | null) => <InjectedAuthProvider credentials={published}>{shell}</InjectedAuthProvider>;
    const screen = await renderScreen(compact ? inlineApp(null) : <AuthProvider initialCredentials={credentials}>{shell}</AuthProvider>);
    try {
        if (compact) {
            expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(1);
            await screen.update(inlineApp(credentials));
            expect(replace).not.toHaveBeenCalled();
        }
        expect(storage.getState().isDataReady).toBe(false);
        expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(0);
        // The restoring state holds the launch curtain, which draws the Loading planet above the app.
        expect(screen.root.findAll(node => node.props?.testID === 'workspace-account-restoring').length).toBeGreaterThan(0);
        if (compact) {
            await act(async () => {
                publishAppliedActiveServerRuntimeAvailability(true);
                storage.setState({ endpointStatus: 'offline', socketStatus: 'disconnected', endpointReason: null, syncError: null });
            });
            await vi.waitFor(() => expect(screen.root.findAll(node => node.props?.testID === 'home-unreachable-retry').length).toBeGreaterThan(0));
        }
        await act(async () => {
            if (compact) storage.setState({ endpointStatus: 'online', socketStatus: 'connected' });
            settings.resolve();
            await restoration;
            await sync.awaitBootstrapForegroundAcquisition();
        });
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(1);
        });
        expect(screen.root.findByType('AdmittedWorkspace').props.accountId).toBe(accountId);
        expect(screen.root.findByType('AdmittedWorkspace').props.catalog.length).toBeGreaterThan(0);
        if (compact) {
            const layoutEvent = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } };
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId('split-canvas-host'), 'onLayout', layoutEvent);
                const groupId = screen.root.findByType('AdmittedWorkspace').props.groupId;
                invokeTestInstanceHandler(screen.findByTestId(`split-canvas-content-slot-${groupId}`), 'onLayout', layoutEvent);
            });
            await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
            expect(replace.mock.calls.map(([href]) => href)).toEqual([]);
        }
        expect(storage.getState().settingsVersion).toBe(0);
        expect(requests).toContain('/v1/account/profile');
        expect(requests).toContain('/v2/account/settings');
    } finally {
        settings.resolve();
        await screen.unmount();
        await (await restoration).dispose();
        dimensions?.mockRestore();
        navigation.pathname = '/';
        window.history.replaceState(null, '', previousHref);
    }
});

it('admits Home with the exact Account’s retained Session rows while Settings refresh is pending', async () => {
    const accountId = 'warm-shell-restore';
    const serverId = 'srv_warm_shell_restore';
    const cachedSessionId = 'warm-home-session';
    const settingsStarted = createDeferred<void>();
    const settings = createDeferred<void>();
    saveSessionListWarmCacheEntries(serverId, accountId, {
        [cachedSessionId]: {
            sessionId: cachedSessionId, name: 'Retained Home Session', path: '/repo',
            metadataVersion: 1, agentStateVersion: 0, updatedAt: 2, createdAt: 1,
            active: false, activeAt: 2, archivedAt: null,
        },
    });
    const restoration = restoreServerAccountForTest({
        serverUrl: 'https://warm-shell-restore.example.test', serverIdentityId: serverId, accountId,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') {
                settingsStarted.resolve();
                await settings.promise;
                return Response.json({ content: null, version: 0 });
            }
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    await settingsStarted.promise;
    const { credentials } = await restoration;
    function WorkspaceRead() {
        const active = useOptionalWorkspaceNavigation(value => value?.active === true);
        const retained = storage(state => state.sessionListRowsByServerId[serverId]?.[cachedSessionId]?.metadata?.name);
        return React.createElement('HomeSessionRow', { active, name: retained });
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><WorkspaceRead /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
    </AuthProvider>);
    try {
        expect(storage.getState().isDataReady).toBe(false);
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[cachedSessionId]?.metadata?.name)
            .toBe('Retained Home Session');
        await vi.waitFor(() => expect(screen.root.findByType('HomeSessionRow').props).toMatchObject({
            active: true, name: 'Retained Home Session',
        }));
        await act(async () => { settings.resolve(); });
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(screen.root.findByType('HomeSessionRow').props.active).toBe(true);
        });
    } finally {
        settings.resolve();
        await screen.unmount();
        await (await restoration).dispose();
    }
});

it('shows the startup state, then the Home Retry, while the first Account waits on a disconnected Sync, and still admits it after', async () => {
    const previousHref = window.location.href;
    navigation.pathname = '/session/recovering-session';
    window.history.replaceState(null, '', navigation.pathname);
    const accountId = 'first-shell-disconnected';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
    const settingsStarted = createDeferred<void>();
    const settings = createDeferred<void>();
    const restoration = restoreServerAccountForTest({
        serverUrl: 'https://first-shell-disconnected.example.test', accountId, credentials,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') {
                settingsStarted.resolve();
                await settings.promise;
                return Response.json({ content: null, version: 0 });
            }
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/friends' || path === '/v1/friends/requests') return Response.json({ friends: [], requests: [] });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    await settingsStarted.promise;
    function WorkspaceRead() {
        const navigation = useOptionalWorkspaceNavigation();
        return React.createElement('AdmittedWorkspace', { catalog: navigation?.catalog });
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><WorkspaceRead /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
    </AuthProvider>);
    const byTestId = (testID: string) => screen.root.findAll(node => node.props?.testID === testID);
    try {
        // Pending first Account: the navigator stays unmounted (the cold deep link waits), but the
        // person sees the startup state rather than an empty root.
        expect(storage.getState().isDataReady).toBe(false);
        expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(0);
        expect(byTestId('workspace-account-restoring').length).toBeGreaterThan(0);
        expect(screen.root.findAll(node => typeof node.props?.testID === 'string' && node.props.testID.includes('skeleton'))).toHaveLength(0);
        // The Home stops answering: the same unreachable state and Retry the app shows elsewhere.
        await act(async () => {
            publishAppliedActiveServerRuntimeAvailability(true);
            storage.setState({ endpointStatus: 'offline', socketStatus: 'disconnected', endpointReason: null, syncError: null });
        });
        await vi.waitFor(() => expect(byTestId('home-unreachable-retry').length).toBeGreaterThan(0));
        expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(0);
        // Sync comes back and data becomes ready: the workspace (and its deep link) is admitted.
        await act(async () => {
            storage.setState({ endpointStatus: 'online', socketStatus: 'connected' });
            settings.resolve();
            await restoration;
            await sync.awaitBootstrapForegroundAcquisition();
        });
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(screen.root.findAllByType('AdmittedWorkspace')).toHaveLength(1);
        });
        expect(byTestId('workspace-account-restoring')).toHaveLength(0);
    } finally {
        settings.resolve();
        await screen.unmount();
        await (await restoration).dispose();
        navigation.pathname = '/';
        window.history.replaceState(null, '', previousHref);
    }
});

it.each([1440, 390])('replaces the cold Session prepaint with a single Home failure at %s px', async width => {
    const { saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
    const { SessionListSkeletonRows } = await import('@/components/sessions/shell/SessionListSkeletonRows');
    const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
    const accountId = `cold-offline-${width}`;
    const serverId = `srv_cold_offline_${width}`;
    const credentials = {
        token: createAccountTokenForTests(accountId),
        secret: Buffer.alloc(32, 7).toString('base64url'),
    };
    const pathname = '/session/cold-offline-session';
    const previousHref = window.location.href;
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
    navigation.pathname = pathname;
    window.history.replaceState(null, '', pathname);
    const readingCredentials = createDeferred<void>();
    const failFirstRead = createDeferred<void>();
    let homeOffline = false;
    let holdFirstRead = true;
    const account = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`,
        serverIdentityId: serverId,
        accountId,
        credentials,
        retainFailedColdRestore: true,
        requestOwnsReachabilityProbes: true,
        async prepareHome() {
            const scope = { serverId, accountId };
            saveAccountProfile(scope, { ...profileDefaults, id: accountId, name: 'Cached Account' });
            saveAccountSettings(scope, settingsDefaults, 1);
        },
        async request(input, init) {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') {
                if (holdFirstRead) {
                    holdFirstRead = false;
                    readingCredentials.resolve();
                    await failFirstRead.promise;
                }
                if (homeOffline) throw new TypeError('Failed to fetch');
                return Response.json(await createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            }
            if (homeOffline) throw new TypeError('Failed to fetch');
            const probe = createServerAccountConnectionProbeHttpResponse(path);
            if (probe) return probe;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 1 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    function SessionRoute() {
        const workspace = useOptionalWorkspaceNavigation();
        return <>
            {React.createElement('ColdSessionRoute', { inputPending: workspace?.inputPending, launchPathname: workspace?.launchPathname })}
            {workspace?.inputPending ? <PhoneTabNavRowProvider leading={null} trailing={null}><SessionListSkeletonRows /></PhoneTabNavRowProvider> : null}
        </>;
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await readingCredentials.promise;
        const app = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><SessionRoute /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
        </InjectedAuthProvider>);
        screen = app;
        expect(app.root.findByType('ColdSessionRoute').props.inputPending).toBe(true);
        expect(app.findHostByTestId('session-list-skeleton')).toBeTruthy();

        await act(async () => {
            homeOffline = true;
            failFirstRead.resolve();
        });
        await vi.waitFor(() => {
            expect(readHomeAdmission(getActiveServerSnapshot())?.verdict.kind).toBe('offline');
            expect(app.findHostByTestId('home-unreachable-retry')).toBeTruthy();
        });
        expect.soft(app.root.findAllByType('ColdSessionRoute')).toHaveLength(0);
        expect.soft(app.findHostByTestId('session-list-skeleton')).toBeNull();
        expect.soft(app.getTextContent()).toContain('Your key is safe on this device');
        expect.soft(app.getTextContent()).not.toContain('Your machines and sessions appear here again once it answers.');
        expect(app.findHostByTestId('home-unreachable-use-another')).toBeTruthy();

        homeOffline = false;
        await app.pressByTestIdAsync('home-unreachable-retry');
        await vi.waitFor(() => {
            expect(app.root.findByType('ColdSessionRoute').props).toMatchObject({ inputPending: false, launchPathname: pathname });
            expect(app.findHostByTestId('home-unreachable-retry')).toBeNull();
        }, { timeout: 8000 });
        expect(window.location.pathname).toBe(pathname);
    } finally {
        failFirstRead.resolve();
        await screen?.unmount();
        await account.dispose();
        finishLaunchCurtain();
        dimensions.mockRestore();
        navigation.pathname = '/';
        window.history.replaceState(null, '', previousHref);
    }
});

it.each([
    { pathname: '/' },
    { pathname: '/settings' },
    { pathname: '/settings', unfocusedSession: true },
    { pathname: '/session/held-session' },
    { pathname: '/session/held-session/file',
        query: '?path=alpha.txt&source=file&anchor=fileLine&startLine=1#fileLine',
        details: { details: 'file', path: 'alpha.txt', source: 'file', startLine: '1' }, hash: '#fileLine' },
    { pathname: '/session/held-session/commit', query: '?sha=abc123',
        details: { details: 'commit', sha: 'abc123' }, hash: '' },
])(
    'restores the opened address through Account verification at $pathname (unfocused Session: $unfocusedSession)',
    async ({ pathname, query, details, hash, unfocusedSession }) => {
        const { loadAccountSettings, saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { loadAccountProfile, saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { captureActiveServerAccountScopeLifetime, readLocalAccountPresentation } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkspaceLocalChromeContext } = await import('./WorkspaceRouteHostingContext');
        const { useDestinationRouter } = await import('./DestinationInstanceHost');
        const { hrefForDestinationRef, useCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
        const { WorkspaceShell } = await import('./WorkspaceShell');
        const { registerWorkspaceRouteContext } = await import('./workspaceRouteContext');
        const { AppPaneModalProvider } = await import('../providers/AppPaneModalProvider');
        const { DefaultTheme, ThemeProvider } = await import('expo-router/build/react-navigation/native/index');
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
        const { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } =
            await import('@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1');
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const { router: expoRouter } = await import('expo-router');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('./workspacePersistence');
        const { createWorkspaceState, reduceWorkspaceState } = await import('./workspaceState');
        const isHome = pathname === '/';
        const isSession = pathname.startsWith('/session/');
        const href = `${pathname}${query ?? ''}`;
        const previousSettings = storage.getState().localSettings;
        if (details) storage.getState().applyLocalSettings({ uiMultiPanePanelsEnabled: true, paneArrangement: 'session' }, { persist: false });
        if (isSession || unfocusedSession) {
            await prepareSessionDraftPersistenceStorage();
            // Load the Session graph first: on a cold worker its transform alone outlasts the wait for the composer.
            await import('@/components/sessions/shell/SessionDestinationBody');
            await import('@/components/sessions/shell/SessionView');
        }
        if (!isSession && !isHome) {
            await Promise.all([import('@/app/(app)/settings/index'), import('@/app/(app)/settings/_layout')]);
        }
        // ExpoRoot supplies the module context in production. Keep the real
        // destination modules, including the Settings layout wrapping its leaf.
        const routes: Readonly<Record<string, () => Promise<unknown>>> = {
            './(app)/index.tsx': () => import('@/app/(app)/index'),
            './(app)/session/[id]/file.tsx': () => import('@/app/(app)/session/[id]/file'),
            './(app)/session/[id]/commit.tsx': () => import('@/app/(app)/session/[id]/commit'),
            './(app)/settings/index.tsx': () => import('@/app/(app)/settings/index'),
            './(app)/settings/_layout.tsx': () => import('@/app/(app)/settings/_layout'),
        };
        registerWorkspaceRouteContext(Object.assign((key: string) => routes[key]?.(), { keys: () => Object.keys(routes) }));
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const plainSession = createPlainSessionWithDisplayRecordFixture({ id: 'held-session', seq: 4, active: true });
        const secret = new Uint8Array(32).fill(43);
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } =
            await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const writer = await Encryption.create(secret);
        const dataKey = new Uint8Array(32).fill(41);
        await writer.initializeSessions(new Map([[plainSession.id, dataKey]]));
        const cipher = writer.getSessionEncryption(plainSession.id);
        const metadata = { path: '/fixture', host: 'fixture' };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!cipher || !owner.ok) throw new Error('Expected an encrypted Session fixture');
        const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
        const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
        const material = { type: 'legacy' as const, secret };
        const randomBytes = (length: number) => new Uint8Array(length).fill(31);
        if (!display.owner) throw new Error('Expected the Session owner display fixture');
        const sharedDisplay = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee',
            display: display.shared, encryptPayload: payload => cipher.encryptRaw(payload) });
        const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee',
            display: display.owner, material, writePolicy, randomBytes });
        if (!sharedDisplay.ok || !ownerDisplay.ok) throw new Error('Expected encrypted Session display fixtures');
        const existingSession = {
            ...plainSession, encryptionMode: 'e2ee' as const,
            metadata: await cipher.encryptRaw(sharedMetadata),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy, material, ownerMetadata: owner.ownerMetadata, randomBytes }),
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })),
            displayProjectionV1: { v: 1 as const, metadataLayoutVersion: 1 as const, sourceMetadataVersion: plainSession.metadataVersion,
                shared: sharedDisplay.envelope, owner: ownerDisplay.envelope },
        };
        const accountId = 'held-verification';
        const credentials = {
            secret: encodeBase64(secret, 'base64url'),
            token: createAccountTokenForTests(accountId),
        };
        const serverIdentityId = 'srv_held_verification';
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const previousHref = window.location.href;
        navigation.pathname = pathname;
        window.history.replaceState(null, '', href);
        const account = await restoreServerAccountForTest({
            serverUrl: 'https://held-verification.example.test',
            accountId, credentials, serverIdentityId, retainFailedColdRestore: true,
            async prepareHome(home) {
                const scope = { serverId: getServerProfileById(home.id)?.serverIdentityId ?? home.id, accountId };
                saveAccountProfile(scope, { ...profileDefaults, id: accountId, name: 'Cached name' });
                saveAccountSettings(scope, { ...settingsDefaults, tabBarSize: 'large' }, 1);
                const homeTab = createWorkspaceState({ id: 'saved-home', target: { kind: 'sessions', params: {} }, pinned: true, preview: false });
                const addressed: import('../destinations/compactAppDestinationCatalog').DestinationRef = isHome ? { kind: 'settings', params: { pageId: '' } }
                    : isSession ? { kind: 'session', params: { id: existingSession.id, serverId: scope.serverId } }
                    : { kind: 'settings', params: { pageId: '' } };
                const withAddress = reduceWorkspaceState(homeTab, { type: 'openTab', groupId: homeTab.focusedGroupId,
                    tab: { id: 'saved-address', target: addressed, pinned: true, preview: false } });
                const layout = unfocusedSession ? reduceWorkspaceState(reduceWorkspaceState(withAddress, {
                    type: 'openSplitTab', groupId: homeTab.focusedGroupId, newGroupId: 'session-split',
                    tab: { id: 'saved-split-session', target: { kind: 'session', params: { id: existingSession.id } }, pinned: true, preview: false },
                    axis: 'row', placement: 'after', availableSizePx: 1440, minimumFirstSizePx: 320, minimumSecondSizePx: 320,
                }), { type: 'focusGroup', groupId: homeTab.focusedGroupId })
                    : isHome ? withAddress : reduceWorkspaceState(withAddress, { type: 'activateTab',
                        groupId: homeTab.focusedGroupId, tabId: 'saved-home' });
                workspaceLayoutsState.set(workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), serializeWorkspaceLayout(layout));
            },
            async request(input, init) {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/account/encryption/currentness') {
                    entered.resolve();
                    await release.promise;
                    return Response.json(await createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                }
                if (path === '/v2/sessions/held-session') return Response.json({ session: existingSession });
                if (path === '/v2/sessions/held-session/messages' || path === '/v1/sessions/held-session/messages') {
                    return Response.json({ messages: [], hasMore: false });
                }
                if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [existingSession], next: null, hasNext: false });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 1 });
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                return createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        let mounts = 0;
        function Probe() {
            const chrome = React.useContext(WorkspaceLocalChromeContext);
            const state = useOptionalWorkspaceNavigation();
            const liveCatalog = useCompactAppDestinations();
            const router = useDestinationRouter();
            React.useEffect(() => { mounts++; }, []);
            const tabId = state?.state.groups[state.state.focusedGroupId].activeTabId;
            const target = tabId ? state?.state.tabs[tabId]?.target : undefined;
            const visiblePathname = target && state?.catalog ? hrefForDestinationRef(state.catalog, target) : null;
            return <>
                {React.createElement('PrepaintProbe', {
                    chrome, inputPending: state?.inputPending, active: state?.active, requestNavigation: () => router.replace('/search'),
                    visibleTabId: tabId, visiblePathname, groupId: state?.state.focusedGroupId,
                    splitTarget: state?.state.tabs['saved-split-session']?.target,
                })}
                {!isHome ? <WorkspaceShell catalog={liveCatalog} /> : null}
            </>;
        }
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await entered.promise;
            const persistedScope = { serverId: getActiveServerSnapshot().serverId, accountId };
            expect(loadAccountProfile(persistedScope).id).toBe(accountId);
            expect(loadAccountSettings(persistedScope).version).toBe(1);
            expect(readLocalAccountPresentation()).toMatchObject({
                profileScope: { serverId: account.serverId, accountId },
                settings: { tabBarSize: 'large' },
            });
            screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
                <ThemeProvider value={DefaultTheme}><AppPaneModalProvider><SessionCockpitChromeRegistryProvider>
                    <AppShellPluginUiProjectionProvider>
                        <WorkspaceAppShellProvider><MainAppTabStateProvider><Probe /></MainAppTabStateProvider></WorkspaceAppShellProvider>
                    </AppShellPluginUiProjectionProvider>
                </SessionCockpitChromeRegistryProvider></AppPaneModalProvider></ThemeProvider>
            </InjectedAuthProvider>);
            let firstPaintTabId: string | undefined;
            let firstPaintPane: ReturnType<typeof screen.findHostByTestId> = null;
            if (isSession && !details) {
                const probe = screen.root.findByType('PrepaintProbe');
                expect(probe.props.chrome).toMatchObject({ profileId: accountId, displayName: 'Cached name', settings: { tabBarSize: 'large' } });
                expect(probe.props.inputPending).toBe(true);
                expect(probe.props.active).toBe(true);
                expect(probe.props.visiblePathname?.split('?')[0]).toBe(pathname);
                firstPaintTabId = probe.props.visibleTabId;
                expect(captureActiveServerAccountScopeLifetime()).toBeNull();
                expect(screen.root.findAll(node => node.props.inert === true).length).toBeGreaterThan(0);
                const viewport = { x: 0, y: 0, width: 1440, height: 900 };
                const layoutEvent = { nativeEvent: { layout: viewport } };
                await act(async () => {
                    invokeTestInstanceHandler(screen!.findByTestId('split-canvas-host'), 'onLayout', layoutEvent);
                    invokeTestInstanceHandler(screen!.findByTestId(`split-canvas-content-slot-${probe.props.groupId}`), 'onLayout', layoutEvent);
                });
                firstPaintPane = screen.findHostByTestId(`workspace-retained-${firstPaintTabId}`);
                expect(firstPaintPane).toBeTruthy();
                expect(screen.findHostByTestId('session-composer-input')).toBeNull();
                vi.mocked(expoRouter.replace).mockClear();
                await act(async () => { probe.props.requestNavigation(); });
                expect(expoRouter.replace).not.toHaveBeenCalled();

            } else {
                expect(screen.root.findAllByType('PrepaintProbe')).toHaveLength(0);
                expect(screen.findByTestId('workspace-account-restoring')).toBeTruthy();
                expect(captureActiveServerAccountScopeLifetime()).toBeNull();
            }

            const history = vi.spyOn(window.history, 'replaceState');
            try {
                await act(async () => { release.resolve(); });
                if (details) {
                    await vi.waitFor(() => {
                        expect(screen?.root.findByType('PrepaintProbe').props.inputPending).toBe(false);
                    });
                    const probe = screen.root.findByType('PrepaintProbe');
                    const layoutEvent = { nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } };
                    await act(async () => {
                        invokeTestInstanceHandler(screen!.findByTestId('split-canvas-host'), 'onLayout', layoutEvent);
                        invokeTestInstanceHandler(screen!.findByTestId(`split-canvas-content-slot-${probe.props.groupId}`), 'onLayout', layoutEvent);
                    });
                    const readFirstSessionAddress = () => history.mock.calls
                        .map(([, , address]) => typeof address === 'string' ? new URL(address, window.location.origin) : null)
                        .find(address => address?.pathname === '/session/held-session');
                    await vi.waitFor(() => expect(readFirstSessionAddress()).toBeDefined(), { timeout: 8000 });
                    const expectAddress = (address: URL | undefined) => {
                        expect(address?.searchParams.get('serverId')).toBe(serverIdentityId);
                        expect(Object.fromEntries(address?.searchParams ?? [])).toMatchObject(details);
                        expect(address?.hash).toBe(hash);
                    };
                    expectAddress(readFirstSessionAddress());
                    await act(async () => { await vi.dynamicImportSettled(); });
                    expectAddress(new URL(window.location.href));
                    return;
                }
            } finally {
                history.mockRestore();
            }
            await vi.waitFor(() => {
                expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe(accountId);
                expect(screen?.root.findByType('PrepaintProbe').props.inputPending).toBe(false);
                expect(screen?.root.findByType('PrepaintProbe').props.active).toBe(true);
            });
            expect(readLocalAccountPresentation()).toBeNull();
            await vi.waitFor(() => expect(screen?.root.findByType('PrepaintProbe').props.visiblePathname?.split('?')[0]).toBe(pathname));
            if (!isHome && !isSession) {
                const probe = screen.root.findByType('PrepaintProbe');
                const layoutEvent = { nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } };
                await act(async () => {
                    invokeTestInstanceHandler(screen!.findByTestId('split-canvas-host'), 'onLayout', layoutEvent);
                    invokeTestInstanceHandler(screen!.findByTestId(`split-canvas-content-slot-${probe.props.groupId}`), 'onLayout', layoutEvent);
                    if (unfocusedSession) {
                        invokeTestInstanceHandler(screen!.findByTestId('split-canvas-content-slot-session-split'), 'onLayout', layoutEvent);
                    }
                });
            }
            if (unfocusedSession) {
                const probe = () => screen!.root.findByType('PrepaintProbe');
                const pane = screen.findByTestId('workspace-retained-saved-split-session');
                expect(pane).toBeTruthy();
                await vi.waitFor(() => expect(probe().props.splitTarget).toEqual({
                    kind: 'session', params: { id: existingSession.id, serverId: serverIdentityId },
                }));
                await vi.waitFor(() => expect(pane.findAll(node => node.props.testID === 'session-composer-input').length).toBeGreaterThan(0),
                    { timeout: 8000 });
                expect(probe().props.visibleTabId).toBe('saved-address');
                expect(probe().props.groupId).toBe('group:1');
                expect(window.location.search).toBe('');
            }
            await act(async () => { await vi.dynamicImportSettled(); });
            await vi.waitFor(() => {
                if (isHome) return;
                const control = screen?.findByTestId(isSession ? 'session-composer-input' : 'settings-overview-notifications');
                expect(control, JSON.stringify({
                    liveTab: screen?.root.findByType('PrepaintProbe').props.visibleTabId,
                    testIds: [...new Set(screen?.root.findAll(node => typeof node.props.testID === 'string').map(node => node.props.testID))].slice(-55),
                })).toBeTruthy();
                expect(control?.props.disabled).not.toBe(true);
                let ancestor = control;
                while (ancestor) {
                    expect(ancestor.props.inert).not.toBe(true);
                    expect(ancestor.props.accessibilityElementsHidden).not.toBe(true);
                    ancestor = ancestor.parent;
                }
                if (isSession) {
                    expect(control?.props.editable).not.toBe(false);
                }
            }, { timeout: 8000 });
            expect(mounts).toBe(1);
            if (isSession) {
                expect(screen.root.findAll(node => node.props.inert === true)).toHaveLength(0);
                expect(screen.findHostByTestId(`workspace-retained-${firstPaintTabId}`)).toBe(firstPaintPane);
                expect(screen.root.findByType('PrepaintProbe').props.visibleTabId).toBe(firstPaintTabId);
            }
            expect(window.location.pathname).toBe(pathname);
        } finally {
            release.resolve();
            dimensions.mockRestore();
            if (details) storage.setState({ localSettings: previousSettings });
            await screen?.unmount();
            await account.dispose();
            navigation.pathname = '/';
            window.history.replaceState(null, '', previousHref);
        }
    },
);
