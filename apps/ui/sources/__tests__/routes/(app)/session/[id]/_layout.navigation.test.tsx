import * as React from 'react';
import { createNavigatorFactory, StackRouter, useNavigationBuilder, useRoute } from 'expo-router/build/react-navigation/core/index';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { withLayoutContext } from 'expo-router/build/layouts/withLayoutContext';
import { router as installedRouter } from 'expo-router/build/imperative-api';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionRouteHomesFixture, installSessionRouteCommonModuleMocks } from './sessionRouteTestHelpers';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

const routeRuntime = vi.hoisted(() => ({ pathname: '/session/session-unloaded', replace: vi.fn(), navigate: vi.fn() }));

// Expo's route context contains only this layout's params. Its parsed search
// params live on the child route; use the real installed navigator underneath.
installSessionRouteCommonModuleMocks({ text: async () => vi.importActual('@/text'), modal: async () => vi.importActual('@/modal'), nativeNavigation: async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const core = await vi.importActual<typeof import('expo-router/build/react-navigation/core/index')>('expo-router/build/react-navigation/core/index');
        const native = await vi.importActual<typeof import('expo-router/build/react-navigation/native/index')>('expo-router/build/react-navigation/native/index');
    return { ...native, ...createReactNavigationNativeMock(), useRoute: core.useRoute, useNavigationState: core.useNavigationState,
        useNavigationBuilder: core.useNavigationBuilder, StackRouter: core.StackRouter };
}, router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const boundary = createExpoRouterMock({ router: { navigate: routeRuntime.navigate } });
    return { ...boundary.module, useLocalSearchParams: () => useRoute().params ?? {},
        usePathname: () => routeRuntime.pathname,
        useRouter: () => ({ replace: routeRuntime.replace, navigate: routeRuntime.navigate }),
        Slot: function SessionChild() {
            const route = useRoute<{ key: string; name: string; params?: { id?: string } }>();
            return React.createElement('SessionChild', { sessionId: route.params?.id });
        } };
} });

function Navigator(props: Readonly<{ children: React.ReactNode }>) {
    const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, { children: props.children });
    return <NavigationContent>{state.routes.map(route => <React.Fragment key={route.key}>{descriptors[route.key].render()}</React.Fragment>)}</NavigationContent>;
}
const Root = withLayoutContext(createNavigatorFactory(Navigator)().Navigator);
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const Layout = (await import('@/app/(app)/session/[id]/_layout')).default;
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const homesFixture = await createSessionRouteHomesFixture();
// Expo's root follows the browser's Back and Forward through this one window port.
beforeEach(() => { vi.stubGlobal('window', Object.assign(new EventTarget(), { history: { replaceState: vi.fn(), pushState: vi.fn() } })); });
const credentialRollbacks: Array<() => Promise<boolean>> = [];
afterEach(async () => {
    await standardCleanup();
    for (const rollback of credentialRollbacks.splice(0).reverse()) await rollback();
    vi.unstubAllGlobals();
    homesFixture.restore();
    routeRuntime.replace.mockClear();
    routeRuntime.navigate.mockClear();
    routeRuntime.pathname = '/session/session-unloaded';
});

async function signInToHomes(serverIds: readonly string[]) {
    homesFixture.seed(serverIds);
    const [{ TokenStorage }, { createAccountTokenForTests }] = await Promise.all([
        import('@/auth/storage/tokenStorage'), import('@/dev/testkit/fixtures/accountToken'),
    ]);
    for (const serverId of serverIds) {
        const credentials = { token: createAccountTokenForTests(serverId, { currentAccount: true }) };
        const signIn = await TokenStorage.setCredentialsForServerUrlWithRollback(
            `https://${serverId}.example`, { serverId }, credentials,
        );
        if (!signIn) throw new Error(`Could not sign in to ${serverId}`);
        credentialRollbacks.push(signIn.rollback);
    }
}

it('admits a cold Home-qualified Session leaf when the Home is on its parsed child, not the layout', async () => {
    await signInToHomes(['home-a', 'home-b']);
    routeRuntime.pathname = '/session/session-unloaded/follow';
    const context = getMockContext({
        _layout: () => <Root />,
        'session/[id]/_layout': Layout,
        'session/[id]/follow': () => React.createElement('SessionChild'),
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <ExpoRoot context={context} location={new URL('https://happier.test/session/session-unloaded/follow?serverId=home-b')} />
    </InjectedAuthProvider>);
    expect(screen.findAllByType('SessionChild').map(child => child.props.sessionId)).toEqual(['session-unloaded']);
    expect(screen.findAllByTestId('session-home-chooser')).toHaveLength(0);
});

it('does not use the focused sibling Home to admit a retained bare Session', async () => {
    await signInToHomes(['home-a', 'home-b']);
    routeRuntime.pathname = '/session/session-bare';
    const context = getMockContext({
        _layout: () => <Root />,
        'session/[id]/_layout': Layout,
        'session/[id]/index': () => React.createElement('SessionChild'),
        'session/[id]/info': () => React.createElement('SessionChild'),
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <ExpoRoot context={context} location={new URL('https://happier.test/session/session-bare')} />
    </InjectedAuthProvider>);
    expect(screen.findAllByType('SessionChild')).toHaveLength(0);
    expect(screen.findAllByTestId('session-home-chooser')).toHaveLength(1);

    await act(async () => {
        routeRuntime.pathname = '/session/session-qualified/info';
        installedRouter.push('/session/session-qualified/info?serverId=home-b');
    });
    expect(screen.findAllByType('SessionChild').map(child => child.props.sessionId)).toEqual(['session-qualified']);
    expect(screen.findAllByTestId('session-home-chooser')).toHaveLength(1);
});

it('keeps the cold parsed child file target when its sole Home qualifies the route', async () => {
    homesFixture.seed(['home-b']);
    routeRuntime.pathname = '/session/session-unloaded/file';
    const context = getMockContext({
        _layout: () => <Root />,
        'session/[id]/_layout': Layout,
        'session/[id]/file': () => React.createElement('SessionChild'),
    });
    await renderScreen(<InjectedAuthProvider credentials={null}>
        <ExpoRoot context={context} location={new URL('https://happier.test/session/session-unloaded/file?path=src%2Fa.ts&startLine=7')} />
    </InjectedAuthProvider>);
    expect(routeRuntime.replace).toHaveBeenCalledWith('/session/session-unloaded/file?serverId=home-b&path=src%2Fa.ts&startLine=7');
});

it('qualifies a cold sole-Home Session link once the workspace admits the Account, so the page never stays blank', async () => {
    homesFixture.seed(['home-b']);
    // Loaded here, not at the top: a static import would load the navigation modules before this file installs their mocks.
    const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
    const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
    const unavailable = () => { throw new Error('Unexpected workspace navigation'); };
    const pending: WorkspaceNavigationContextValue = {
        active: false, inputPending: true, canGoBack: false, canGoForward: false,
        state: createWorkspaceState({ id: 'home-tab', target: { kind: 'home', params: {} }, pinned: false, preview: false }),
        openHref: () => false, activateTab: unavailable, closeTab: unavailable, closeTabs: unavailable, dispatch: unavailable,
        navigationForTab: unavailable, registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
    let admit: () => void = () => {};
    function AdmittingWorkspace(props: React.PropsWithChildren) {
        const [value, setValue] = React.useState(pending);
        admit = () => setValue({ ...pending, inputPending: false });
        return <WorkspaceNavigationProvider value={value}>{props.children}</WorkspaceNavigationProvider>;
    }
    const context = getMockContext({
        _layout: () => <AdmittingWorkspace><Root /></AdmittingWorkspace>,
        'session/[id]/_layout': Layout,
        'session/[id]/index': () => React.createElement('SessionChild'),
    });
    await renderScreen(<InjectedAuthProvider credentials={null}>
        <ExpoRoot context={context} location={new URL('https://happier.test/session/session-unloaded')} />
    </InjectedAuthProvider>);
    // Account admission is the fact this route waits on: navigation issued before it is refused.
    await act(async () => { admit(); });
    expect(routeRuntime.replace.mock.calls.map(([href]) => href)).toEqual(['/session/session-unloaded?serverId=home-b']);
});

it.each([
    { leaf: 'file', suffix: 'file', query: 'path=src%2Fa.ts&startLine=7', membership: 'unknown' },
    { leaf: 'file', suffix: 'file', query: 'path=src%2Fa.ts&startLine=7', membership: 'ambiguous' },
    { leaf: 'message/[messageId]', suffix: 'message/message-1', query: 'jumpChildId=call%3A1', membership: 'unknown' },
    { leaf: 'runs/[runId]', suffix: 'runs/run-1', query: 'retryInputLocalId=retry%3A1', membership: 'ambiguous' },
    { leaf: 'sharing', suffix: 'sharing', query: 'shareDirectory=team', membership: 'unknown' },
])('opens the cold $leaf link on the chosen Home with $membership membership', async ({ leaf, suffix, query, membership }) => {
    homesFixture.seed(['home-a', 'home-b']);
    routeRuntime.pathname = `/session/session-unloaded/${suffix}`;
    const { getStorage } = await import('@/sync/domains/state/storage');
    const store = getStorage();
    const previous = store.getState().ordinarySessionListMembershipByServerId;
    if (membership === 'ambiguous') store.setState({ ordinarySessionListMembershipByServerId: {
        'home-a': ['session-unloaded'], 'home-b': ['session-unloaded'],
    } });
    try {
        const context = getMockContext({
            _layout: () => <Root />,
            'session/[id]/_layout': Layout,
            [`session/[id]/${leaf}`]: () => React.createElement('SessionChild'),
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ExpoRoot context={context} location={new URL(`https://happier.test${routeRuntime.pathname}?${query}`)} />
        </InjectedAuthProvider>);
        expect(screen.findAllByType('SessionChild')).toHaveLength(0);
        expect(routeRuntime.navigate).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('session-home-chooser.list:homes:option:home-b');
        await vi.waitFor(() => expect(routeRuntime.navigate).toHaveBeenCalledWith(
            `${routeRuntime.pathname}?serverId=home-b&${query}`, expect.anything(),
        ));
        expect(routeRuntime.navigate).toHaveBeenCalledTimes(1);
        expect(routeRuntime.replace).not.toHaveBeenCalled();
    } finally {
        store.setState({ ordinarySessionListMembershipByServerId: previous });
    }
});
