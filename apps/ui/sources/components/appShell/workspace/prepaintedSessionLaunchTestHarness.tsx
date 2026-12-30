import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import type { LaunchCurtainState } from '@/boot/launchCurtain';
import { expect, vi } from 'vitest';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { configureConnectedServerSocketBoundary, createServerAccountConnectionProbeHttpResponse, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

installTokenStorageWebPlatformMocks();
// Only native styling/icons and browser navigation are substituted; Account restore,
// local prepaint, Home admission, the workspace and the launch curtain use production owners.
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const navigation = vi.hoisted(() => ({ pathname: '/session/held-session' }));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: navigation.pathname, segments: [] }).module,
    usePathname: () => navigation.pathname,
}));
vi.mock('expo-router/build/react-navigation/native/index', async importOriginal => {
    const native = await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>();
    const boundary = (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock();
    return { ...native, usePreventRemove: boundary.usePreventRemove };
});
vi.mock('expo-router/build/react-navigation/bottom-tabs/index', () => ({
    BottomTabView: ({ state, descriptors, navigation: tabs, tabBar }: Readonly<{
        state: { index: number; routes: readonly { key: string }[] };
        descriptors: Readonly<Record<string, { render: () => React.ReactNode }>>;
        navigation: unknown;
        tabBar: (props: object) => React.ReactNode;
    }>) => <>{descriptors[state.routes[state.index].key].render()}{tabBar({ state, descriptors, navigation: tabs })}</>,
}));
// The browser Portal host is a DOM element; Test Renderer renders portal children inline.
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));
vi.mock('react-dom', async importOriginal => {
    const dom = await importOriginal<typeof import('react-dom')>();
    return { ...dom, default: { ...dom, createPortal: (children: React.ReactNode) => children }, createPortal: (children: React.ReactNode) => children };
});
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside this cold launch'); },
}));
vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));

await initializeRealAppRuntimeForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
const { useOptionalWorkspaceNavigation, useWorkspaceFocusedRoute } = await import('./WorkspaceNavigationContext');
const { WorkspaceShell } = await import('./WorkspaceShell');
const { useCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
const { AppPaneModalProvider } = await import('../providers/AppPaneModalProvider');
const { DefaultTheme, ThemeProvider } = await import('expo-router/build/react-navigation/native/index');
const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { useLaunchCurtainState, finishLaunchCurtain } = await import('@/boot/launchCurtain');
const { readLocalAccountPresentation } = await import('@/sync/domains/scope/activeServerAccountScope');
const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
const { saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('./workspacePersistence');
const { createWorkspaceState } = await import('./workspaceState');
const { encodeBase64 } = await import('@/encryption/base64');
type Refusal = Readonly<{ name: string; respond: () => Response }>;
type PrepaintedSessionLaunch = Readonly<{
    screen: Awaited<ReturnType<typeof renderScreen>>;
    answerHome: () => Promise<void>;
    paint: () => Promise<void>;
    curtain: () => LaunchCurtainState;
}>;

/**
 * A cold reload of a Session tab the person had open. The Account's cached chrome prepaints the workspace while the
 * Home is verified; the Home's first answer is a failure (`refusal`), or nothing at all, and the restore's verdict
 * replaces the prepainted tab with its card: the tab takes no input until the Home admits the Account, so the card is
 * the whole window. The launch curtain must leave so the person can act on that card.
 */
export async function expectPrepaintedSessionLaunchShowsHomeCard(refusal?: Refusal, search = '') {
    await withPrepaintedSessionLaunch({ home: refusal, search }, async ({ screen, answerHome, paint, curtain }) => {
        await answerHome();
        await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull(), { timeout: 5000 });
        // Only a Home that does not answer offers Retry; a refusal's card names its own cause.
        expect(Boolean(screen.findHostByTestId('home-unreachable-retry'))).toBe(!refusal);
        // Every one of them leads to another Home, so a Home that can't open never locks the person in.
        expect(screen.findHostByTestId('home-unreachable-use-another')).not.toBeNull();
        await paint();
        expect(screen.root.findAllByType('WorkspaceProbe')).toHaveLength(0);
        expect(curtain()).toBe('leaving');
    });
}

export async function withPrepaintedSessionLaunch(
    options: Readonly<{ home?: 'admitted' | Refusal; search?: string; children?: React.ReactNode }>,
    verify: (launch: PrepaintedSessionLaunch) => Promise<void>,
) {
    const { home, search = '', children } = options;
    const admit = home === 'admitted';
    const refusal = typeof home === 'object' ? home : undefined;
    await prepareSessionDraftPersistenceStorage();
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const accountId = 'prepainted-session-' + (admit ? 'admitted' : refusal?.name ?? 'unreachable');
    const credentials = {
        secret: encodeBase64(new Uint8Array(32).fill(43), 'base64url'),
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    };
    const identityReadStarted = createDeferred<void>();
    const homeAnswers = createDeferred<void>();
    const previousHref = window.location.href;
    window.history.replaceState(null, '', navigation.pathname + search);
    const account = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, accountId, credentials,
        serverIdentityId: 'srv_' + accountId.replaceAll('-', '_'), retainFailedColdRestore: true, requestOwnsReachabilityProbes: true,
        ...(admit ? { configureSocket: configureConnectedServerSocketBoundary } : {}),
        async prepareHome(home) {
            const scope = { serverId: getServerProfileById(home.id)?.serverIdentityId ?? home.id, accountId };
            saveAccountProfile(scope, { ...profileDefaults, id: accountId, name: 'Cached name' });
            saveAccountSettings(scope, settingsDefaults, 1);
            const layout = createWorkspaceState({ id: 'saved-session', pinned: true, preview: false,
                target: { kind: 'session', params: { id: 'held-session', serverId: scope.serverId } } });
            workspaceLayoutsState.set(workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), serializeWorkspaceLayout(layout));
        },
        async request(input, init) {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption') {
                identityReadStarted.resolve();
                await homeAnswers.promise;
                if (refusal) return refusal.respond();
                if (admit && path === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                }
            }
            // An unreachable Home's origin is aborted: every request fails as the browser reports it.
            if (!admit && !refusal) throw new TypeError('Failed to fetch');
            if (admit && path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/health' || admit) {
                const probe = createServerAccountConnectionProbeHttpResponse(path);
                if (probe) return probe;
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    function Probe() {
        const workspace = useOptionalWorkspaceNavigation();
        const focusedRoute = useWorkspaceFocusedRoute();
        return <>
            {React.createElement('WorkspaceProbe', {
                active: workspace?.active,
                inputPending: workspace?.inputPending,
                target: focusedRoute?.target,
            })}
            {children}
            <WorkspaceShell catalog={useCompactAppDestinations()} />
        </>;
    }
    function CurtainProbe() {
        return React.createElement('CurtainProbe', { state: useLaunchCurtainState() });
    }
    const paint = async () => {
        await act(async () => {
            for (let frame = 0; frame < 3; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        });
    };
    document.documentElement.classList.add('launch-planet');
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await identityReadStarted.promise;
        expect(readLocalAccountPresentation()?.profileScope.accountId).toBe(accountId);
        screen = await renderScreen(<>
            <InjectedAuthProvider credentials={account.credentials}>
                <ThemeProvider value={DefaultTheme}><AppPaneModalProvider><SessionCockpitChromeRegistryProvider>
                    <AppShellPluginUiProjectionProvider>
                        <WorkspaceAppShellProvider><MainAppTabStateProvider><Probe /></MainAppTabStateProvider></WorkspaceAppShellProvider>
                    </AppShellPluginUiProjectionProvider>
                </SessionCockpitChromeRegistryProvider></AppPaneModalProvider></ThemeProvider>
            </InjectedAuthProvider>
            <CurtainProbe />
        </>);
        const curtain = (): LaunchCurtainState => screen!.root.findByType('CurtainProbe').props.state;
        await paint();
        // The retained tab prepaints under the curtain while its Home is still being reached.
        expect(screen.root.findByType('WorkspaceProbe').props.inputPending).toBe(true);
        expect(screen.findHostByTestId('home-unreachable')).toBeNull();
        expect(curtain()).toBe('up');

        const answerHome = async () => {
            await act(async () => { homeAnswers.resolve(); });
        };
        await verify({ screen, curtain, paint, answerHome });
    } finally {
        homeAnswers.resolve();
        dimensions.mockRestore();
        await screen?.unmount();
        finishLaunchCurtain();
        await account.dispose();
        window.history.replaceState(null, '', previousHref);
    }
}
