// @vitest-environment jsdom
import { createRequire } from 'node:module';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
// Welcome carries its route's contexts to another host; `require` reaches the instances the router itself reads.
vi.mock('expo-router/build/react-navigation/core/useIsFocused', () => createRequire(import.meta.url)('expo-router/build/react-navigation/core/useIsFocused'));
vi.mock('expo-router/build/global-state/removalPrevention', () => createRequire(import.meta.url)('expo-router/build/global-state/removalPrevention'));
vi.mock('expo-router/build/Route', () => createRequire(import.meta.url)('expo-router/build/Route'));
// Native screens are the platform boundary. Like a real stack, every route in it stays mounted under the top one.
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
    NativeStackView: (props: Readonly<{
        state: Readonly<{ routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => <>{props.state.routes.map(({ key }) => <React.Fragment key={key}>{props.descriptors[key]!.render()}</React.Fragment>)}</>,
}));

await initializeAuthRouteRuntimeForTests();
const { ExpoRoot, Stack, router } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { WelcomeHost } = await import('@/components/onboarding/preAuth/WelcomeHost');
const { default: WelcomePage } = await import('@/app/(app)/index');
const { default: TeamInvitationPage } = await import('@/app/(app)/join/[token]');
const { default: TeamSignInPage } = await import('@/app/(app)/teams/[teamId]/sign-in');
const { openAddHome } = await import('./openAddHome');
const { createTeamInvitationTargetBindingV1 } = await import('@happier-dev/protocol/teams');
const { upsertServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');

const INVITATION = 'I'.repeat(43);
const ABSENT_HOME = 'srv_home_not_here';
const invitationPath = `/join/${INVITATION}?${new URLSearchParams({
    target: ABSENT_HOME, targetBinding: createTeamInvitationTargetBindingV1({ token: INVITATION, homeTarget: ABSENT_HOME }),
})}`;

const HOME_STEP = 'relay-select-route-content';
const WELCOME = 'unauth-shell-route-welcome';
let locks: ReturnType<typeof installWebLockManagerMock>;
let screen: Awaited<ReturnType<typeof renderScreen>>;
beforeEach(() => { locks = installWebLockManagerMock(); });
afterEach(async () => {
    await standardCleanup();
    locks.restore();
    window.history.replaceState(null, '', '/');
});

async function openApp(path: string) {
    window.history.replaceState(null, '', path);
    const context = getMockContext({
        _layout: () => <Stack screenOptions={{ headerShown: false }} />,
        // The shipped layout keeps Welcome under every page a link opens.
        '(app)/_layout': { default: () => <Stack screenOptions={{ headerShown: false }} />, unstable_settings: { anchor: 'index' } },
        '(app)/index': WelcomePage,
        '(app)/join/[token]': TeamInvitationPage,
        '(app)/teams/[teamId]/sign-in': TeamSignInPage,
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}>
        <WelcomeHost><ExpoRoot context={context} location={new URL(window.location.href)} /></WelcomeHost>
    </AuthProvider>);
}
const welcomeShown = () => screen.findByTestId('welcome-host')?.props.pointerEvents === 'auto';
const expectHomeStep = async () => {
    await vi.waitFor(() => expect(screen.findByTestId(HOME_STEP)).not.toBeNull());
    expect(welcomeShown()).toBe(true);
    expect(screen.findByTestId(WELCOME)).toBeNull();
};

it.each([
    ['a Team invitation', invitationPath, 'team-join-add-home'],
    ['a Team sign-in link', '/teams/team-1/sign-in?target=srv_home_not_here', 'team-sign-in-add-home-action'],
])('Add Home on %s opens the Home step, and again after going back', async (_name, path, addHome) => {
    await openApp(path);
    await vi.waitFor(() => expect(screen.findByTestId(addHome)).not.toBeNull());
    // Welcome stands ready under the link's page before anybody presses.
    await vi.waitFor(() => expect(screen.findByTestId(WELCOME)).not.toBeNull());
    expect(welcomeShown()).toBe(false);
    await screen.pressByTestIdAsync(addHome);
    await expectHomeStep();

    await act(async () => { router.back(); });
    await vi.waitFor(() => expect(welcomeShown()).toBe(false));
    await screen.pressByTestIdAsync(addHome);
    await expectHomeStep();
});

it.each(['the built-in Home', 'a preset Home from the web address'])('opens the Home step over a Welcome already showing %s', async (home) => {
    const preset = 'https://preset-home.example.test';
    if (home !== 'the built-in Home') await setActiveServerId((await upsertServerProfile({ serverUrl: preset })).id, { scope: 'device' });
    await openApp(home === 'the built-in Home' ? '/' : `/?server=${encodeURIComponent(preset)}`);
    await vi.waitFor(() => expect(screen.findByTestId(WELCOME)).not.toBeNull());
    expect(welcomeShown()).toBe(true);
    await act(async () => { openAddHome(router); });
    await expectHomeStep();
});

it.each(['/', '/?server=https%3A%2F%2Fpreset-home.example.test'])('asks for the address a caller names when Welcome already stands at %s', async (path) => {
    await openApp(path);
    await vi.waitFor(() => expect(screen.findByTestId('welcome-host')).not.toBeNull());
    await act(async () => { openAddHome(router, { address: 'https://named-home.example.test' }); });
    await vi.waitFor(() => expect(screen.findAll(({ props }) => props.value === 'https://named-home.example.test').length).toBeGreaterThan(0));
});
