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
const platform = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' | 'android' }));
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
        usePathname() { return useAddress().pathname.split('/').map(decodeURIComponent).join('/'); },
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
        Platform: {
            get OS() { return platform.os; },
            select: <T,>(values: Partial<Record<typeof platform.os | 'native' | 'default', T>>) =>
                values[platform.os] ?? (platform.os === 'web' ? undefined : values.native) ?? values.default,
        },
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
const { RootLayoutRedirectGate } = await import('./RootLayoutRedirectGate');
const { cancelHomeArrival } = await import('@/components/hub/homeArrival');
const { WizardAuthReturnRouteContext } = await import('@/components/onboarding/state/wizardResume');
const { PROTECTED_DESTINATION_PARAM } = await import('@/auth/routing/authRouting');
const { PASSWORD_RECOVERY_ROUTE } = await import('@/components/onboarding/preAuth/SignedOutRecoveryWorkflow');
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
    platform.os = 'web';
    setAdmittedWorkspaceEntryHref(null);
    expo.select('/');
    window.history.replaceState(null, '', '/');
    locks.restore();
    storage.restore();
});

const credentials: AuthCredentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
const teamContinuation = '/teams/team-b/sign-in';
function RecoveryReturnProbe() {
    const signInEntry = React.useContext(WizardAuthReturnRouteContext);
    return <div data-testid="recovery-return" data-return-to={signInEntry?.returnTo} />;
}

function ScenarioRouteOutlet() {
    const path = usePathname();
    const { isAuthenticated } = useAuth();
    return <RootLayoutRedirectGate>
        {path === PASSWORD_RECOVERY_ROUTE
            ? <RecoveryReturnProbe />
            : path === '/' && !isAuthenticated ? <WelcomeRoute /> : <div data-testid="landing" />}
    </RootLayoutRedirectGate>;
}

function ArrivalApp({ published }: Readonly<{ published: AuthCredentials | null }>) {
    return <InjectedAuthProvider credentials={published}>
        <WelcomeHost>
            <WorkspaceAppShellProvider><ScenarioRouteOutlet /></WorkspaceAppShellProvider>
        </WelcomeHost>
    </InjectedAuthProvider>;
}

function openEntry(path: string) {
    window.history.pushState(null, '', path);
    expo.select(path);
}

it.each([
    { path: '/session/session-a', expected: '/session/session-a' },
    { path: '/settings', expected: '/settings' },
    { path: '/sessions', expected: '/sessions' },
    { path: '/workflows/builtin%3Afirst-review', expected: '/workflows/builtin%3Afirst-review' },
    { path: '/workflows/plugin%3Aexample.workflows%2Ffirst-review', expected: '/workflows/plugin%3Aexample.workflows%2Ffirst-review' },
    { path: '/workflows/00000000-0000-4000-8000-000000000904', expected: '/workflows/00000000-0000-4000-8000-000000000904' },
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
    const screen = await renderScreen(<ArrivalApp published={null} />);
    try {
        expect(screen.findByTestId('welcome-host')).not.toBeNull();
        expect(window.location.pathname).toBe('/');
        expect(screen.findAllByTestId('landing')).toHaveLength(0);
        if (team) {
            const { resolvePostAuthLanding } = await import('@/components/onboarding/state/resolvePostAuthLanding');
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
                    publication = screen.update(<ArrivalApp published={state.credentials} />);
                },
            });
            if (!publication) throw new Error('Stored credentials were never published');
            await publication;
        } else {
            await screen.update(<ArrivalApp published={credentials} />);
        }
        // Credential publication starts admission. Wait for its address to settle
        // independently of the workspace body and verify its Home qualification.
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe(expected);
        });
        if (expected.startsWith('/session/')) {
            expect(new URL(window.location.href).searchParams.get('serverId')).toBe(home.id);
        }
    } finally {
        await screen.unmount();
        if (stored) await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
    }
});

it('returns to a second protected entry in the same document after signing in again', async () => {
    await upsertAndActivateServer({ serverUrl: 'https://arrival-home.example.test', source: 'manual', scope: 'device' });
    openEntry('/session/session-a');
    const screen = await renderScreen(<ArrivalApp published={null} />);
    try {
        expect(window.location.pathname).toBe('/');
        await screen.update(<ArrivalApp published={credentials} />);
        expect(window.location.pathname).toBe('/session/session-a');
        await screen.update(<ArrivalApp published={null} />);
        await React.act(async () => { openEntry('/settings/account'); });
        expect(window.location.pathname).toBe('/');
        expect(screen.findByTestId('welcome-host')).not.toBeNull();
        await screen.update(<ArrivalApp published={credentials} />);
        expect(window.location.pathname).toBe('/settings/account');
    } finally {
        await screen.unmount();
    }
});

it('reopens the exact Discussion draft after a cold sign-in', async () => {
    await upsertAndActivateServer({ serverUrl: 'https://arrival-home.example.test', source: 'manual', scope: 'device' });
    const draftId = '00000000-0000-4000-8000-000000000904';
    openEntry(`/discussions/new?draftId=${draftId}&sourceSurface=discussions`);
    const screen = await renderScreen(<ArrivalApp published={null} />);
    try {
        expect(window.location.pathname).toBe('/');
        await screen.update(<ArrivalApp published={credentials} />);
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/discussions/new');
            expect(window.location.search).toBe(`?draftId=${draftId}`);
        });
    } finally {
        await screen.unmount();
    }
});

it('carries the protected entry through the recovery route until recovery chooses to return', async () => {
    await upsertAndActivateServer({ serverUrl: 'https://arrival-home.example.test', source: 'manual', scope: 'device' });
    openEntry('/settings/account');
    const screen = await renderScreen(<ArrivalApp published={null} />);
    try {
        expect(window.location.pathname).toBe('/');
        const returnTo = window.location.pathname + window.location.search;
        const pending = new URLSearchParams(window.location.search).get(PROTECTED_DESTINATION_PARAM);
        expect(pending).toBeTruthy();
        // Expo publishes the recovery address when the EmailPasswordAuthPanel opens recovery.
        const recoveryHref = PASSWORD_RECOVERY_ROUTE + '?' + new URLSearchParams({ [PROTECTED_DESTINATION_PARAM]: pending! });
        await React.act(async () => { openEntry(recoveryHref); });
        expect(screen.findByTestId('recovery-return')?.props['data-return-to']).toBe(returnTo);
        await screen.update(<ArrivalApp published={credentials} />);
        expect(window.location.pathname).toBe(PASSWORD_RECOVERY_ROUTE);
        await React.act(async () => { router.replace(returnTo); });
        expect(window.location.pathname).toBe('/settings/account');
    } finally {
        await screen.unmount();
    }
});

it.each([
    { os: 'ios', retainedAccount: false },
    { os: 'ios', retainedAccount: true },
    { os: 'android', retainedAccount: false },
    { os: 'android', retainedAccount: true },
] as const)('returns to a protected deep link through Expo on $os (retained Account: $retainedAccount)', async ({ os, retainedAccount }) => {
    platform.os = os;
    const home = await upsertAndActivateServer({ serverUrl: 'https://arrival-home.example.test', source: 'manual', scope: 'device' });
    expo.select('/settings');
    const screen = await renderScreen(<ArrivalApp published={null} />);
    try {
        expect(new URL(expo.read(), window.location.origin).pathname).toBe('/');
        const { retireLocalAccountPresentation, readLocalAccountPresentation } = await import('@/sync/domains/scope/activeServerAccountScope');
        try {
            if (retainedAccount) {
                const { saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
                const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
                const { profileDefaults } = await import('@/sync/domains/profiles/profile');
                const { settingsDefaults } = await import('@/sync/domains/settings/settings');
                const { hydrateLocalSyncState } = await import('@/sync/localHydration');
                const scope = { serverId: home.id, accountId: 'account-a' };
                saveAccountProfile(scope, { ...profileDefaults, id: scope.accountId });
                saveAccountSettings(scope, settingsDefaults, 1);
                // The connection's local restore can publish before Account verification completes.
                hydrateLocalSyncState(credentials);
                expect(readLocalAccountPresentation()?.profileScope).toEqual(scope);
            }
            await screen.update(<ArrivalApp published={credentials} />);
            expect(new URL(expo.read(), window.location.origin).pathname).toBe('/settings');
        } finally {
            retireLocalAccountPresentation();
        }
    } finally {
        await screen.unmount();
    }
});
