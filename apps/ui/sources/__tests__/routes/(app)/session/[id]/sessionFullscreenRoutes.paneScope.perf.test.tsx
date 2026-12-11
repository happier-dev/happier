import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routeParams = { id: 'session-1', serverId: 'server-1' };

vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useLocalSearchParams: () => routeParams,
    useNavigation: () => ({ canGoBack: () => true, goBack: vi.fn() }),
    useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }),
    useIsFocused: () => true,
}));
vi.mock('@/components/appShell/workspace/DestinationInstanceHost', () => ({
    useDestinationPaneScopeId: (fallback: string) => fallback,
    useDestinationPageTitle: () => {},
}));
vi.mock('@/components/appShell/workspace/createWorkspaceRouteEntry', () => ({
    WorkspaceRouteEntry: ({ Body }: { Body: React.ComponentType }) => <Body />,
}));
vi.mock('@/hooks/session/useHydrateSessionForRoute', () => ({
    useHydrateSessionForRoute: () => ({ status: 'ready' }),
}));
vi.mock('@/sync/domains/session/sessionRouteHydrationState', () => ({
    isSessionRouteHydrationAvailable: () => true,
    isSessionRouteHydrationMissing: () => false,
}));
vi.mock('@/components/workspaceCockpit/useMobileWorkspaceExperienceState', () => ({
    useMobileWorkspaceExperienceState: () => ({ cockpitEnabled: false }),
}));
vi.mock('@/components/workspaceCockpit/session/useSessionCockpitLegacyLeafRedirect', () => ({
    useSessionCockpitLegacyLeafRedirect: () => false,
}));
vi.mock('@/components/workspaceCockpit/useFullscreenDetailsRouteAutoRedirect', () => ({
    useFullscreenDetailsRouteAutoRedirect: () => {},
}));
vi.mock('@/components/sessions/terminal/useSessionTerminalAvailability', () => ({
    useSessionTerminalAvailability: () => ({ terminalEnabled: true, dockLocation: 'right', sidebarTabAvailable: true }),
}));
vi.mock('@/components/sessions/panes/SessionRightPanel', () => ({
    SessionRightPanel: React.memo(() => null),
}));
vi.mock('@/components/sessions/panes/SessionFullscreenPaneSafeAreaView', () => ({
    SessionFullscreenPaneSafeAreaView: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

import { FilesScreenRoute } from '@/app/(app)/session/[id]/files';
import { SessionGitScreenRoute } from '@/app/(app)/session/[id]/git';
import { TerminalScreenRoute } from '@/app/(app)/session/[id]/terminal';

const SCOPE_ID = createSessionPaneScopeId('session-1', 'server-1');

describe('Win 1: fullscreen session pane routes scope locality', () => {
    it.each([
        ['files', FilesScreenRoute, 'files'],
        ['git', SessionGitScreenRoute, 'git'],
        ['terminal', TerminalScreenRoute, 'terminal'],
    ] as const)('%s route performs 0 extra renders on unrelated right/bottom/main pane mutations', async (_label, RouteComponent, expectedTab) => {
        let controller!: AppPaneScopeApi;
        let renders = 0;

        function PaneController() {
            controller = useAppPaneScope(SCOPE_ID);
            return null;
        }
        function RouteProbe() {
            renders += 1;
            return <RouteComponent />;
        }
        const MemoProbe = React.memo(RouteProbe);
        // Measure the route component directly with React.Profiler.
        let routeRenders = 0;
        const onRender = () => { routeRenders += 1; };

        const screen = await renderScreen(
            <AppPaneProvider>
                <PaneController />
                <React.Profiler id={expectedTab} onRender={onRender}>
                    <RouteComponent />
                </React.Profiler>
            </AppPaneProvider>,
        );

        expect(controller.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: expectedTab });
        const rendersAfterMount = routeRenders;
        void MemoProbe;
        void renders;

        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                controller.setRightTabState(expectedTab, { tick });
                controller.setBottomTabState('terminal', { tick });
                controller.setMainTab(tick % 2 === 0 ? 'activity' : 'chat');
            });
        }

        expect(routeRenders - rendersAfterMount).toBe(0);
        await screen.unmount();
    });
});
