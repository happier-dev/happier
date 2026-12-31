import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    CurrentRouteLocationProvider,
    type CurrentRouteLocation,
} from '@/components/appShell/workspace/currentRouteLocation';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { CurrentUiContextReader } from './CurrentUiContextProvider';
import type { CurrentUiContextMountedEnrichment } from './currentUiContextModel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const observerMetrics = vi.hoisted(() => ({
    providerContentRenders: 0,
    composeNavigationCalls: 0,
    publishedMountProjections: [] as Array<unknown>,
    visibleModalKind: null as string | null,
    visibleModalId: null as string | null,
}));

vi.mock('./currentUiContextModel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./currentUiContextModel')>();
    return {
        ...actual,
        composeCurrentUiContextSnapshot: (...args: Parameters<typeof actual.composeCurrentUiContextSnapshot>) => {
            observerMetrics.composeNavigationCalls += 1;
            return actual.composeCurrentUiContextSnapshot(...args);
        },
        composeCurrentUiContextSnapshotFromNavigation: (...args: Parameters<typeof actual.composeCurrentUiContextSnapshotFromNavigation>) => {
            if (args[1]) observerMetrics.publishedMountProjections.push(args[1]);
            return actual.composeCurrentUiContextSnapshotFromNavigation(...args);
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (options: any) => options.web ?? options.default },
    });
});

vi.mock('@/utils/runtime/useHostActivelyViewed', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/runtime/useHostActivelyViewed')>()),
    readHostActivelyViewed: () => true,
    subscribeToHostActivelyViewed: () => () => {},
    useHostActivelyViewed: () => true,
}));

const EMPTY_COMMANDS = Object.freeze([]);
const STABLE_COMMAND_INVENTORY = Object.freeze({
    read: () => EMPTY_COMMANDS,
    subscribe: () => () => {},
});

vi.mock('./CurrentUiContextCommands', () => ({
    CurrentUiContextCommandsProvider: ({ children }: { children: React.ReactNode }) => children,
    CurrentUiContextWorkspaceCommandsBoundary: ({ children }: { children: React.ReactNode }) => children,
    useCurrentUiContextCommandInventory: () => {
        observerMetrics.providerContentRenders += 1;
        return STABLE_COMMAND_INVENTORY;
    },
}));

vi.mock('@/modal', async () => ({
    ...(await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
    useVisibleModalKind: () => observerMetrics.visibleModalKind,
}));

vi.mock('@/modal/ModalProvider', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/modal/ModalProvider')>()),
    useVisibleModalKind: () => observerMetrics.visibleModalKind,
    useVisibleModalId: () => observerMetrics.visibleModalId,
    useModalContentId: () => null,
}));

const {
    CurrentUiContextProvider,
    useOptionalCurrentUiContextReader,
    usePublishCurrentUiContext,
} = await import('./CurrentUiContextProvider');

describe('CurrentUiContextProvider root render isolation cost contract', () => {
    afterEach(() => {
        standardCleanup();
        observerMetrics.providerContentRenders = 0;
        observerMetrics.composeNavigationCalls = 0;
        observerMetrics.publishedMountProjections = [];
        observerMetrics.visibleModalKind = null;
        observerMetrics.visibleModalId = null;
    });

    it('renders CurrentUiContextProviderContent 0 times across 20 route navigations while keeping reader snapshots and route retirement live', async () => {
        let setRoute!: (next: CurrentRouteLocation) => void;
        let capturedReader: CurrentUiContextReader | null = null;
        let childRenders = 0;
        let readerNotifications = 0;

        function AppContentProbe() {
            childRenders += 1;
            capturedReader = useOptionalCurrentUiContextReader();
            const enrichment = React.useMemo(() => ({
                recordRef: { kind: 'session' as const, id: 's0' },
                entity: { kind: 'session' as const, label: 'Initial Session' },
            }), []);
            usePublishCurrentUiContext(enrichment);
            return React.createElement('AppContentProbe');
        }

        function Harness() {
            const [location, setLocation] = React.useState<CurrentRouteLocation>({
                pathname: '/session/s0',
                params: { id: 's0' },
            });
            setRoute = setLocation;
            const stableTree = React.useMemo(
                () => (
                    <AppPaneProvider>
                        <MainAppTabStateProvider>
                            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                                <CurrentUiContextProvider>
                                    <AppContentProbe />
                                </CurrentUiContextProvider>
                            </PluginSurfaceFocusEligibilityProvider>
                        </MainAppTabStateProvider>
                    </AppPaneProvider>
                ),
                [],
            );
            return (
                <CurrentRouteLocationProvider value={location}>
                    {stableTree}
                </CurrentRouteLocationProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(observerMetrics.providerContentRenders).toBeGreaterThan(0);
            expect(capturedReader).not.toBeNull();
            expect(capturedReader!.readCurrentUiContext()?.navigation.screen).toBe('session/:id');
            expect(capturedReader!.readCurrentRecordRef?.()).toEqual({ kind: 'session', id: 's0' });

            const unsubscribe = capturedReader!.subscribe(() => {
                readerNotifications += 1;
            });

            // Reset counts after initial mount.
            observerMetrics.providerContentRenders = 0;
            childRenders = 0;
            readerNotifications = 0;

            for (let i = 1; i <= 20; i += 1) {
                const nextScreen = i % 2 === 0
                    ? { pathname: `/session/s${i}`, params: { id: `s${i}` }, segments: ['(app)', 'session', '[id]'] }
                    : { pathname: `/machine/m${i}`, params: { id: `m${i}` }, segments: ['(app)', 'machine', '[id]'] };
                await act(async () => {
                    setRoute(nextScreen);
                });
            }

            // Root wrapper Content must NOT re-render across route navigations, nor cascade into children.
            expect(observerMetrics.providerContentRenders).toBe(0);
            expect(childRenders).toBe(0);

            // Live reader contract MUST still receive every navigation update and retire the stale route record.
            expect(readerNotifications).toBeGreaterThanOrEqual(20);
            expect(capturedReader!.readCurrentUiContext()?.navigation.screen).toBe('session/:id');
            expect(capturedReader!.readCurrentRecordRef?.()).toBeNull();

            // Navigating to a distinct screen updates the published navigation snapshot immediately.
            await act(async () => {
                setRoute({ pathname: '/settings', params: {} });
            });
            expect(observerMetrics.providerContentRenders).toBe(0);
            expect(capturedReader!.readCurrentUiContext()?.navigation.screen).toBe('settings');

            unsubscribe();
        } finally {
            await screen.unmount();
        }
    });

    it('skips CurrentUiContextNavigationObserver recomposition on unrelated voice setting edits and reuses frozen defaultProjection for hostReveal mounts', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const initialSettings = storage.getState().settings;
        let capturedReader: CurrentUiContextReader | null = null;
        const reveal = vi.fn();

        function SettingsMountProbe() {
            capturedReader = useOptionalCurrentUiContextReader();
            const enrichment = React.useMemo<CurrentUiContextMountedEnrichment>(() => ({
                recordRef: { kind: 'plugin_page', id: 'settings:voice' },
                commands: [
                    {
                        title: 'Reveal voice model',
                        command: { kind: 'hostReveal', reveal },
                    },
                    {
                        title: 'Run voice action',
                        command: {
                            kind: 'hostLocal',
                            invoke: () => ({ ok: true }),
                        },
                    },
                ],
            }), []);
            usePublishCurrentUiContext(enrichment);
            return React.createElement('SettingsMountProbe');
        }

        function Harness() {
            const location = React.useMemo<CurrentRouteLocation>(() => ({
                pathname: '/settings/voice',
                params: {},
                segments: ['(app)', 'settings', 'voice'],
            }), []);
            return (
                <CurrentRouteLocationProvider value={location}>
                    <AppPaneProvider>
                        <MainAppTabStateProvider>
                            <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                                <CurrentUiContextProvider>
                                    <SettingsMountProbe />
                                </CurrentUiContextProvider>
                            </PluginSurfaceFocusEligibilityProvider>
                        </MainAppTabStateProvider>
                    </AppPaneProvider>
                </CurrentRouteLocationProvider>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(capturedReader).not.toBeNull();
            const withReveal = capturedReader!.readCurrentUiContext(undefined, undefined, true);
            expect(withReveal?.commands?.map(c => c.title)).toEqual(['Run voice action']);
            expect(withReveal?.revealableTargets?.map(c => c.title)).toEqual(['Reveal voice model']);
            const initialProjection = observerMetrics.publishedMountProjections.at(-1) as { revealableTargets?: readonly unknown[] } | undefined;
            expect(initialProjection).toBeDefined();
            expect(Object.isFrozen(initialProjection)).toBe(true);
            expect(Object.isFrozen(initialProjection?.revealableTargets)).toBe(true);

            // Reset after initial mount.
            observerMetrics.composeNavigationCalls = 0;
            const projectionsBefore = observerMetrics.publishedMountProjections.length;

            // Mutate unrelated voice settings (non-privacy fields): must NOT trigger recomposition.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    settings: {
                        ...state.settings,
                        voice: {
                            ...state.settings.voice,
                            providerId: state.settings.voice.providerId === 'local_conversation' ? 'off' : 'local_conversation',
                            ui: {
                                ...state.settings.voice.ui,
                                activityFeedEnabled: !state.settings.voice.ui.activityFeedEnabled,
                            },
                        },
                    },
                }));
            });
            expect(observerMetrics.composeNavigationCalls).toBe(0);

            // Mutate a framework-consumed voice privacy boolean: MUST still recompose immediately,
            // and republishing against the retained hostReveal mount reuses the exact frozen defaultProjection.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    settings: {
                        ...state.settings,
                        voice: {
                            ...state.settings.voice,
                            privacy: {
                                ...state.settings.voice.privacy,
                                shareSessionSummary: !state.settings.voice.privacy.shareSessionSummary,
                            },
                        },
                    },
                }));
            });
            expect(observerMetrics.composeNavigationCalls).toBeGreaterThan(0);
            expect(observerMetrics.publishedMountProjections.length).toBeGreaterThan(projectionsBefore);
            expect(observerMetrics.publishedMountProjections.at(-1)).toBe(initialProjection);
        } finally {
            await act(async () => {
                storage.setState((state) => ({ ...state, settings: initialSettings }));
            });
            await screen.unmount();
        }
    });
});
