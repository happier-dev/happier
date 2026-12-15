// @vitest-environment jsdom
import * as React from 'react';
import type { Href } from 'expo-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';

// Model the Expo platform's URL publications and browser history. The root
// gate produces the Redirect and its authenticated landing; the test's route
// outlet consumes the adapter just as the browser's registered screens do.
const expo = vi.hoisted(() => {
    let href = '/';
    const listeners = new Set<() => void>();
    return {
        read: () => href,
        select(next: string) {
            if (next === href) return;
            href = next;
            listeners.forEach(listener => listener());
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    function useAddress() {
        const href = React.useSyncExternalStore(expo.subscribe, expo.read, expo.read);
        return React.useMemo(() => new URL(href, window.location.origin), [href]);
    }
    function replace(href: unknown) {
        if (typeof href !== 'string') throw new TypeError('Expected a string route from the arrival owners');
        window.history.replaceState(window.history.state, '', href);
        expo.select(href);
    }
    const { module } = createExpoRouterMock({ router: { replace } });
    return {
        ...module,
        Redirect: function Redirect({ href }: Readonly<{ href: Href }>) {
            React.useEffect(() => { replace(href); }, [href]);
            return null;
        },
        usePathname() { return useAddress().pathname; },
        useSegments() {
            const { pathname } = useAddress();
            return React.useMemo(() => pathname.startsWith('/session/')
                ? ['(app)', 'session', '[id]', ...pathname.split('/').slice(3)]
                : ['(app)', ...pathname.split('/').filter(Boolean)], [pathname]);
        },
        useGlobalSearchParams() {
            const address = useAddress();
            return React.useMemo(() => Object.fromEntries(address.searchParams), [address]);
        },
    };
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const phone = { width: 390, height: 844, scale: 2, fontScale: 1 };
    return createReactNativeWebMock({
        useWindowDimensions: () => phone,
        Dimensions: { get: () => phone, addEventListener: () => ({ remove: () => {} }) },
    });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The wizard's view is exercised by its own suite. Its mounted WelcomeRoute
// and the WelcomeHost route/auth bridge remain live in this composition.
vi.mock('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry', () => ({
    PreAuthOnboardingWizardEntry: () => null,
}));

await initializeAuthRouteRuntimeForTests();
const { router, usePathname } = await import('expo-router');
const { InjectedAuthProvider, useAuth } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
const { runAppBootSequence } = await import('@/boot/runAppBootSequence');
const { WelcomeHost, WelcomeRoute } = await import('@/components/onboarding/preAuth/WelcomeHost');
const { WorkspaceAppShellProvider } = await import('@/components/appShell/workspace/WorkspaceAppShellProvider');
const { installWorkspaceBrowserHistory, setAdmittedWorkspaceEntryHref } = await import('@/components/appShell/workspace/workspaceBrowserHistory');
const { resolvePostAuthLanding } = await import('@/components/onboarding/state/resolvePostAuthLanding');
const { RootLayoutRedirectGate } = await import('./RootLayoutRedirectGate');
const { cancelHomeArrival } = await import('@/components/hub/homeArrival');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');

let storage: ReturnType<typeof installLocalStorageMock>;
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => {
    storage = installLocalStorageMock();
    locks = installWebLockManagerMock();
    resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    installWorkspaceBrowserHistory();
});
afterEach(() => {
    cancelHomeArrival();
    setAdmittedWorkspaceEntryHref(null);
    expo.select('/');
    window.history.replaceState(null, '', '/');
    locks.restore();
    storage.restore();
});

const credentials: AuthCredentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
const teamContinuation = '/teams/team-b/sign-in';
function ScenarioRouteOutlet() {
    const path = usePathname();
    const { isAuthenticated } = useAuth();
    return <RootLayoutRedirectGate>
        {path === '/' && !isAuthenticated ? <WelcomeRoute /> : <div data-testid="landing" />}
    </RootLayoutRedirectGate>;
}

it.each([
    { path: '/session/session-a', expected: '/session/session-a' },
    { path: '/settings', expected: '/settings' },
    { path: '/sessions', expected: '/sessions' },
    { path: '/settings/add-phone', expected: '/settings/add-phone', stored: true },
    { path: '/session/session-a/sharing', expected: '/session/session-a/sharing', stored: true },
    { path: '/', expected: '/' },
    { path: '/settings', expected: teamContinuation, team: true },
    { path: '/session/session-a/sharing', expected: '/', account: 'account-b' },
])('settles $path at $expected after credentials become available on a 390 px window', async ({ path, expected, stored, team, account }) => {
    const home = await upsertAndActivateServer({ serverUrl: 'https://arrival-home.example.test', source: 'manual', scope: 'device' });
    if (stored) expect(await TokenStorage.setCredentials(credentials)).toBe(true);
    const address = account ? `${path}?accountId=${account}` : path;
    window.history.replaceState(null, '', address);
    expo.select(address);
    const app = (published: AuthCredentials | null) => <InjectedAuthProvider credentials={published}>
        <WelcomeHost>
            <WorkspaceAppShellProvider><ScenarioRouteOutlet /></WorkspaceAppShellProvider>
        </WelcomeHost>
    </InjectedAuthProvider>;
    const screen = await renderScreen(app(null));
    try {
        expect(screen.findByTestId('welcome-host')).not.toBeNull();
        expect(window.location.pathname).toBe('/');
        expect(screen.findAllByTestId('landing')).toHaveLength(0);
        if (team) {
            // The public Team callback publishes its selection before Account readmission.
            const returnTo = window.location.pathname + window.location.search;
            await React.act(async () => { resolvePostAuthLanding({ replace: router.replace, teamContinuation, returnTo }); });
            expect(window.location.pathname).toBe(teamContinuation);
        }
        if (stored) {
            let publication: Promise<void> | undefined;
            await runAppBootSequence({
                loadFonts: async () => {}, sodiumReady: Promise.resolve(),
                resolveCredentials: () => resolveBootCredentials('web'),
                prepareWarmCache: async () => {}, prepareSessionDrafts: async () => {},
                prepareTranslations: async () => {}, restoreSync: null,
                onReady: state => {
                    expect(state.credentials).toEqual(credentials);
                    publication = screen.update(app(state.credentials));
                },
            });
            if (!publication) throw new Error('Stored credentials were never published');
            await publication;
        } else {
            await screen.update(app(credentials));
        }
        // Account restore withholds private bodies. Its initial URL must already
        // name the admitted page before that later, independent readiness signal.
        if (expected !== teamContinuation) expect(screen.findByTestId('workspace-account-restoring')).not.toBeNull();
        expect(window.location.pathname).toBe(expected);
        if (expected.startsWith('/session/')) {
            expect(new URL(window.location.href).searchParams.get('serverId')).toBe(home.id);
        }
    } finally {
        await screen.unmount();
        if (stored) await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
    }
});
