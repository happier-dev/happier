/** @vitest-environment jsdom */
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

installTokenStorageWebPlatformMocks();
// Only native styling/icons and browser navigation are substituted; Account,
// bootstrap, declaration publication and workspace admission use production owners.
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const navigation = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', segments: [] }).module,
    usePathname: () => navigation.pathname,
}));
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
const { WorkspaceRouteEntry } = await import('./createWorkspaceRouteEntry');
const { WorkspacePhoneHomeArrivalContext, WorkspaceShellWillHostRoutesContext } = await import('./WorkspaceRouteHostingContext');
const { useOptionalWorkspaceNavigation } = await import('./WorkspaceNavigationContext');
const { resolvePostAuthLanding } = await import('@/components/onboarding/state/resolvePostAuthLanding');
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

it.each(['cold', 'compact arrival'] as const)('admits the first Account workspace after real Sync restore reaches data-ready (%s)', async arrival => {
    const compact = arrival === 'compact arrival';
    const accountId = compact ? 'first-phone-restore' : 'first-shell-restore';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
    const dimensions = compact ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : null;
    const settingsStarted = createDeferred<void>();
    const settings = createDeferred<void>();
    const requests: string[] = [];
    const replace = vi.fn();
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
        const { isAuthenticated } = useAuth();
        const navigation = useOptionalWorkspaceNavigation();
        const phoneArrival = React.useContext(WorkspacePhoneHomeArrivalContext);
        const openedWelcome = React.useRef(!isAuthenticated);
        const selected = React.useRef(false);
        React.useLayoutEffect(() => {
            if (!compact || !isAuthenticated || selected.current) return;
            const admitted = phoneArrival?.take();
            if (admitted) {
                selected.current = true;
                replace(admitted);
            } else if (openedWelcome.current) {
                selected.current = true;
                resolvePostAuthLanding({ replace, revealHome: href => {
                    if (href !== '/home' || !phoneArrival?.defer(href)) replace(href);
                } });
            }
        }, [isAuthenticated, phoneArrival]);
        return React.createElement('AdmittedWorkspace', { catalog: navigation?.catalog, accountId: storage.getState().profileScope?.accountId });
    }
    const shell = <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><WorkspaceRead /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>;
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
        if (compact) expect(replace.mock.calls).toEqual([['/home']]);
        expect(storage.getState().settingsVersion).toBe(0);
        expect(requests).toContain('/v1/account/profile');
        expect(requests).toContain('/v2/account/settings');
    } finally {
        settings.resolve();
        await screen.unmount();
        await (await restoration).dispose();
        dimensions?.mockRestore();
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
    }
});

it.each(['/', '/settings', '/session/held-session'])(
    'keeps the addressed workspace mounted and pending at %s until the Home verifies the Account',
    async pathname => {
        const { loadAccountSettings, saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { loadAccountProfile, saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { captureActiveServerAccountScopeLifetime, readLocalAccountPresentation } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkspaceLocalChromeContext } = await import('./WorkspaceRouteHostingContext');
        const { useDestinationRouter } = await import('./DestinationInstanceHost');
        const { router: expoRouter } = await import('expo-router');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const accountId = 'held-verification';
        const credentials = {
            token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            secret: Buffer.alloc(32, 43).toString('base64url'),
        };
        const serverIdentityId = 'srv_held_verification';
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const previousHref = window.location.href;
        navigation.pathname = pathname;
        window.history.replaceState(null, '', pathname);
        const account = await restoreServerAccountForTest({
            serverUrl: 'https://held-verification.example.test',
            accountId, credentials, serverIdentityId, retainFailedColdRestore: true,
            async prepareHome(home) {
                const scope = { serverId: getServerProfileById(home.id)?.serverIdentityId ?? home.id, accountId };
                saveAccountProfile(scope, { ...profileDefaults, id: accountId, name: 'Cached name' });
                saveAccountSettings(scope, { ...settingsDefaults, tabBarSize: 'large' }, 1);
            },
            async request(input, init) {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/account/encryption/currentness') {
                    entered.resolve();
                    await release.promise;
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                }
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
            const router = useDestinationRouter();
            React.useEffect(() => { mounts++; }, []);
            return React.createElement('PrepaintProbe', {
                chrome, inputPending: state?.inputPending, requestNavigation: () => router.replace('/search'),
            });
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
                <AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider><Probe /></WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider>
            </InjectedAuthProvider>);
            const probe = screen.root.findByType('PrepaintProbe');
            expect(probe.props.chrome).toMatchObject({ profileId: accountId, displayName: 'Cached name', settings: { tabBarSize: 'large' } });
            expect(probe.props.inputPending).toBe(true);
            expect(captureActiveServerAccountScopeLifetime()).toBeNull();
            expect(screen.root.findAll(node => node.props.inert === true).length).toBeGreaterThan(0);
            vi.mocked(expoRouter.replace).mockClear();
            await act(async () => { probe.props.requestNavigation(); });
            expect(expoRouter.replace).not.toHaveBeenCalled();

            await act(async () => { release.resolve(); });
            await vi.waitFor(() => {
                expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe(accountId);
                expect(screen?.root.findByType('PrepaintProbe').props.inputPending).toBe(false);
            });
            expect(readLocalAccountPresentation()).toBeNull();
            expect(screen.root.findAll(node => node.props.inert === true)).toHaveLength(0);
            expect(mounts).toBe(1);
            expect(window.location.pathname).toBe(pathname);
        } finally {
            release.resolve();
            await screen?.unmount();
            await account.dispose();
            navigation.pathname = '/';
            window.history.replaceState(null, '', previousHref);
        }
    },
);
