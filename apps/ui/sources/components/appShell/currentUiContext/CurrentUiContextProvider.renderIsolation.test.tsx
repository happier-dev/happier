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

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const observerMetrics = vi.hoisted(() => ({
    providerContentRenders: 0,
    visibleModalKind: null as string | null,
    visibleModalId: null as string | null,
}));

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
                segments: ['(app)', 'session', '[id]'],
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
                setRoute({ pathname: '/settings', params: {}, segments: ['(app)', 'settings'] });
            });
            expect(observerMetrics.providerContentRenders).toBe(0);
            expect(capturedReader!.readCurrentUiContext()?.navigation.screen).toBe('settings');

            unsubscribe();
        } finally {
            await screen.unmount();
        }
    });
});
