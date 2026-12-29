/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// React Native is the platform boundary; Expo Router and navigation state stay real.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { View, ScrollView, Text } = await import('react-native-web');
    return createReactNativeWebMock({ View, ScrollView, Text });
});
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () => await vi.importActual('expo-router/build/react-navigation/native/index'));
const pageStackBoundary = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
    NativeStackView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => {
        pageStackBoundary.render();
        return <div data-testid="page-stack">
            {props.descriptors[props.state.routes[props.state.index]!.key]!.render()}
        </div>;
    },
}));

import type { Href } from 'expo-router';
import type { RouteProp } from 'expo-router/build/react-navigation/native/index';
import type { NativeStackNavigationProp } from 'expo-router/build/react-navigation/native-stack/index';
const { useNavigation, useRoute } = await import('expo-router/build/react-navigation/native/index');
const { ExpoRoot, Stack, router } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
import { WebRouteModalPresenter } from './WebRouteModalPresenter';
import { splitWebRouteModalState } from './routeModalPresentation';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useRouter as useAppRouter } from '@/components/appShell/workspace/destinationRoute';
import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
const { WebRouteModalStack } = await import('./WebRouteModalStack');

function installViewportBoundary(initialWidth: number) {
    let width = initialWidth;
    const queries = new Map<string, MediaQueryList>();
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => width });
    const matches = (query: string) => {
        const minimum = /min-width:\s*(\d+)px/.exec(query);
        const maximum = /max-width:\s*(\d+)px/.exec(query);
        return (!minimum || width >= Number(minimum[1])) && (!maximum || width <= Number(maximum[1]));
    };
    vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
        const previous = queries.get(query);
        if (previous) return previous;
        const target = new EventTarget();
        const mql = Object.assign(target, {
            media: query,
            matches: matches(query),
            onchange: null,
            // The platform boundary dispatches MediaQueryList change events through EventTarget.
            addListener: (listener: Parameters<MediaQueryList['addListener']>[0]) => {
                if (listener) target.addEventListener('change', listener as EventListener);
            },
            removeListener: (listener: Parameters<MediaQueryList['removeListener']>[0]) => {
                if (listener) target.removeEventListener('change', listener as EventListener);
            },
        }) satisfies MediaQueryList;
        Object.defineProperty(mql, 'matches', { get: () => matches(query) });
        queries.set(query, mql);
        return mql;
    });
    return {
        resize(next: number) {
            const previous = new Map([...queries].map(([query, mql]) => [query, mql.matches]));
            width = next;
            for (const [query, mql] of queries) {
                if (previous.get(query) === mql.matches) continue;
                const event = new Event('change');
                Object.defineProperty(event, 'matches', { value: mql.matches });
                mql.dispatchEvent(event);
            }
            window.dispatchEvent(new Event('resize'));
        },
        restore() {
            if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
            else Reflect.deleteProperty(window, 'innerWidth');
        },
    };
}

function StatefulRouteScreen() {
    const [selected, select] = React.useState(false);
    const [draft, setDraft] = React.useState('');
    return <div data-testid="route-screen">
        <button onClick={() => { select(true); setDraft('QA continuity'); }}>Choose Plan</button>
        {selected ? <input aria-label="Selected workflow input" value={draft} onChange={event => setDraft(event.target.value)} /> : null}
    </div>;
}

describe('web route-modal continuity', () => {
    let root: ReturnType<typeof createRoot>;
    let container: HTMLDivElement;
    let viewport: ReturnType<typeof installViewportBoundary>;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        viewport = installViewportBoundary(1440);
        container = document.createElement('div');
        document.body.appendChild(container);
        window.history.replaceState(null, '', '/home');
        pageStackBoundary.render.mockClear();
        root = createRoot(container);
    });
    afterEach(async () => {
        await act(async () => { root.unmount(); });
        container.remove();
        viewport.restore();
        vi.unstubAllGlobals();
    });

    it('returns keyboard focus to the opener when Back closes each nested route dialog', async () => {
        const context = getMockContext({
            _layout: () => <WebRouteModalStack initialRouteName="home">
                <Stack.Screen name="home" options={{ headerShown: false }} />
                <Stack.Screen name="new" options={{ presentation: 'transparentModal', title: 'New Session' }} />
                <Stack.Screen name="picker" options={{ presentation: 'modal', title: 'Select machine' }} />
            </WebRouteModalStack>,
            home: () => <button onClick={() => router.push('/new' as Href)}>Start New Session</button>,
            new: () => <button onClick={() => router.push('/picker' as Href)}>Select machine</button>,
            picker: () => <button>Choose this machine</button>,
        });
        await act(async () => {
            root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />);
        });
        const start = container.querySelector('button')!;
        await act(async () => { start.focus(); start.click(); });
        const newSession = document.querySelector('.happier-route-modal-transparent')!;
        const select = newSession.querySelector('button')!;
        await act(async () => { select.focus(); select.click(); });
        expect(window.location.pathname).toBe('/picker');
        expect(document.querySelector('.happier-route-modal-content')?.contains(document.activeElement)).toBe(true);

        await act(async () => { router.back(); });
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/new');
            expect(document.activeElement).toBe(select);
        });
        await act(async () => { router.back(); });
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/home');
            expect(document.activeElement).toBe(start);
        });
    });

    it('keeps the same route screen and local selection across desktop/sheet changes, but resets for a new route', async () => {
        const renderScreen = () => <StatefulRouteScreen />;
        const onDismiss = vi.fn();
        const render = (routeKey: string) => <WebRouteModalPresenter routeKey={routeKey}
            options={{ presentation: 'modal', title: 'New Session', gestureEnabled: true }} renderScreen={renderScreen}
            onDismiss={onDismiss} background="#fff" />;
        await act(async () => { root.render(render('new-session-route')); });
        const screen = document.querySelector('[data-testid="route-screen"]');
        expect(screen).not.toBeNull();
        expect(document.querySelector('[data-presentation]')?.getAttribute('data-presentation')).toBe('modal');
        await act(async () => { screen?.querySelector('button')?.click(); });
        const input = screen?.querySelector('input');
        expect(input?.value).toBe('QA continuity');

        for (const width of [390, 430, 1440]) {
            await act(async () => { viewport.resize(width); });
            expect(document.querySelector('[data-testid="route-screen"]')).toBe(screen);
            expect(screen?.querySelector('input')).toBe(input);
            expect(input?.value).toBe('QA continuity');
            expect(document.querySelector('[data-presentation]')?.getAttribute('data-presentation'))
                .toBe(width < 768 ? 'formSheet' : 'modal');
            const dialog = document.querySelector('[role="dialog"]');
            const titleId = dialog?.getAttribute('aria-labelledby');
            expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe('New Session');
        }
        expect(onDismiss).not.toHaveBeenCalled();
        await act(async () => { root.render(render('another-route')); });
        expect(document.querySelector('[data-testid="route-screen"]')).not.toBe(screen);
        expect(document.querySelector('[data-testid="route-screen"] input')).toBeNull();
    });

    it('reuses state.routes without allocating when no modal route is open and isolates the page stack from modal-only updates', async () => {
        const homeRoute = { key: 'home-1', name: 'home' } as const;
        const baseRoutes = [homeRoute];
        const splitNoModal = splitWebRouteModalState(
            { routes: baseRoutes, index: 0 },
            () => ({}),
        );
        expect(splitNoModal.pageRoutes).toBe(baseRoutes);
        expect(splitNoModal.pageIndex).toBe(0);
        expect(splitNoModal.modalRoutes).toHaveLength(0);

        let modalNavigation: NativeStackNavigationProp<{ home: undefined; picker: undefined }> | undefined;
        function PickerRoute() {
            const navigation = useNavigation<NativeStackNavigationProp<{ home: undefined; picker: undefined }>>();
            React.useLayoutEffect(() => { modalNavigation = navigation; }, [navigation]);
            return <div data-testid="modal-page">Modal</div>;
        }
        const context = getMockContext({
            _layout: () => <WebRouteModalStack initialRouteName="home">
                <Stack.Screen name="home" options={{ headerShown: false }} />
                <Stack.Screen name="picker" options={{ presentation: 'modal', title: 'Select machine' }} />
            </WebRouteModalStack>,
            home: () => <div data-testid="home-page">Home</div>,
            picker: PickerRoute,
        });
        await act(async () => {
            root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />);
        });
        await vi.waitFor(() => { expect(document.querySelector('[data-testid="home-page"]')).not.toBeNull(); });
        const pageRenderCount = pageStackBoundary.render.mock.calls.length;
        const homePage = document.querySelector('[data-testid="home-page"]');

        // Push a modal, update only its options, then pop it through the real router.
        await act(async () => { router.push('/picker' as Href); });
        await vi.waitFor(() => { expect(modalNavigation).toBeDefined(); });
        expect(document.querySelector('[data-testid="modal-page"]')).not.toBeNull();
        for (const title of ['Select machine (2)', 'Select machine (3)']) {
            await act(async () => { modalNavigation!.setOptions({ title }); });
            const dialog = document.querySelector('[role="dialog"]');
            const titleId = dialog?.getAttribute('aria-labelledby');
            expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe(title);
        }
        await act(async () => { router.back(); });
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/home');
            expect(document.querySelector('[data-testid="modal-page"]')).toBeNull();
        });

        expect(document.querySelector('[data-testid="home-page"]')).toBe(homePage);
        expect(pageStackBoundary.render).toHaveBeenCalledTimes(pageRenderCount);
    });

    it('shows the regular page pushed above a buried modal and restores the modal on Back', async () => {
        const context = getMockContext({
            _layout: () => <WebRouteModalStack initialRouteName="home">
                <Stack.Screen name="home" options={{ headerShown: false }} />
                <Stack.Screen name="picker" options={{ presentation: 'modal', title: 'Select machine' }} />
                <Stack.Screen name="settings" options={{ headerShown: false }} />
            </WebRouteModalStack>,
            home: () => <div data-testid="home-page">Home</div>,
            picker: () => <div data-testid="modal-page">Modal</div>,
            settings: () => <div data-testid="settings-page">Settings</div>,
        });
        await act(async () => {
            root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />);
        });
        await vi.waitFor(() => { expect(document.querySelector('[data-testid="home-page"]')).not.toBeNull(); });
        await act(async () => { router.push('/picker' as Href); });
        expect(document.querySelector('[role="dialog"] [data-testid="modal-page"]')).not.toBeNull();

        await act(async () => { router.push('/settings' as Href); });
        expect(document.querySelector('[data-testid="page-stack"] [data-testid="settings-page"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="modal-page"]')).toBeNull();

        await act(async () => { router.back(); });
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/picker');
            expect(document.querySelector('[role="dialog"] [data-testid="modal-page"]')).not.toBeNull();
        });
        expect(document.querySelector('[data-testid="page-stack"] [data-testid="home-page"]')).not.toBeNull();
    });

    it('releases the sheet when Settings is hosted outside the parked Expo page stack and restores the Wizard on Back', async () => {
        await act(async () => viewport.resize(390));
        function Wizard() {
            const presented = useLayoutPresentationActive();
            return <React.Activity mode={presented ? 'visible' : 'hidden'}>
                <button data-testid="wizard-cancel">Cancel</button>
            </React.Activity>;
        }
        function OpenSettings() {
            const appRouter = useAppRouter();
            // Same destination-aware push as the settings.open keyboard command.
            return <button data-testid="open-settings" onClick={() => appRouter.push('/settings' as Href)}>Settings</button>;
        }
        const catalog = resolveCompactAppDestinations({
            pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
        });
        const context = getMockContext({
            _layout: () => <WebRouteModalStack initialRouteName="home">
                <Stack.Screen name="home" options={{ headerShown: false }} />
                <Stack.Screen name="wizard" options={{ presentation: 'modal', title: 'New Session' }} />
            </WebRouteModalStack>,
            home: () => <div data-testid="home-page">Home</div>,
            wizard: Wizard,
        });
        function BrowserPresentation() {
            const [settings, setSettings] = React.useState(false);
            const [pressed, setPressed] = React.useState(false);
            const workspace: WorkspaceNavigationContextValue = {
                active: true, ownsRoute: settings, overlayActive: !settings, catalog,
                state: createWorkspaceState({ id: 'tab', target: { kind: 'settings', params: {} }, pinned: false, preview: true }),
                openHref: href => {
                    if (href !== '/settings') return false;
                    setSettings(true);
                    return true;
                },
                canGoBack: true, canGoForward: false, back: () => setSettings(false), forward: () => {},
                activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
                navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
                registerBackStep: () => () => {},
            };
            const [location] = React.useState(() => new URL(window.location.href));
            return <WorkspaceNavigationProvider value={workspace}>
                <PluginSurfaceFocusEligibilityProvider active={false} currentUiContextActive={false} preserveParentForPortalSibling>
                    <ExpoRoot context={context} location={location} />
                </PluginSurfaceFocusEligibilityProvider>
                <OpenSettings />
                {settings ? <>
                    <button data-testid="settings-control" onClick={() => setPressed(true)}
                        aria-pressed={pressed}>Settings control</button>
                    <button data-testid="workspace-back" onClick={workspace.back}>Back</button>
                </> : null}
            </WorkspaceNavigationProvider>;
        }
        await act(async () => { root.render(<BrowserPresentation />); });
        await vi.waitFor(() => { expect(document.querySelector('[data-testid="home-page"]')).not.toBeNull(); });
        await act(async () => { router.push('/wizard' as Href); });
        const wizard = '[data-testid="wizard-cancel"]';
        const cancel = document.querySelector<HTMLButtonElement>(`[role="dialog"] ${wizard}`);
        expect(cancel).not.toBeNull();
        expect(cancel?.style.display).not.toBe('none');
        await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="open-settings"]')!.click(); });
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        const control = document.querySelector<HTMLButtonElement>('[data-testid="settings-control"]');
        await act(async () => { control!.click(); });
        expect(control?.getAttribute('aria-pressed')).toBe('true');

        await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="workspace-back"]')!.click(); });
        await vi.waitFor(() => {
            expect(window.location.pathname).toBe('/wizard');
            const cancel = document.querySelector<HTMLButtonElement>(`[role="dialog"] ${wizard}`);
            expect(cancel).not.toBeNull();
            expect(cancel?.style.display).not.toBe('none');
        });
    });

    it('keeps new nested page parameters when a root modal closes', async () => {
        type HomeRoutes = { index: { selection?: string } };
        let homeNavigation: NativeStackNavigationProp<HomeRoutes> | undefined;
        function HomeRoute() {
            const navigation = useNavigation<NativeStackNavigationProp<HomeRoutes>>();
            const route = useRoute<RouteProp<HomeRoutes, 'index'>>();
            React.useLayoutEffect(() => { homeNavigation = navigation; }, [navigation]);
            return <div data-testid="nested-home">{route.params?.selection}</div>;
        }
        const context = getMockContext({
            _layout: () => <WebRouteModalStack initialRouteName="home">
                <Stack.Screen name="home" options={{ headerShown: false }} />
                <Stack.Screen name="picker" options={{ presentation: 'modal', title: 'Select machine' }} />
            </WebRouteModalStack>,
            'home/_layout': () => <WebRouteModalStack screenOptions={{ headerShown: false }} />,
            'home/index': HomeRoute,
            picker: () => <div data-testid="modal-page">Modal</div>,
        });
        await act(async () => {
            root.render(<ExpoRoot context={context} location={new URL(window.location.href)} />);
        });
        const homePage = () => document.querySelector('[data-testid="nested-home"]');
        await vi.waitFor(() => { expect(homeNavigation).toBeDefined(); });
        await act(async () => { homeNavigation!.setParams({ selection: 'earlier' }); });
        expect(homePage()?.textContent).toBe('earlier');

        await act(async () => { router.push('/picker' as Href); });
        await vi.waitFor(() => { expect(document.querySelector('[data-testid="modal-page"]')).not.toBeNull(); });
        await act(async () => { homeNavigation!.setParams({ selection: 'changed underneath' }); });
        await act(async () => { router.back(); });
        await vi.waitFor(() => { expect(document.querySelector('[data-testid="modal-page"]')).toBeNull(); });
        expect(homePage()?.textContent).toBe('changed underneath');
    });
});
