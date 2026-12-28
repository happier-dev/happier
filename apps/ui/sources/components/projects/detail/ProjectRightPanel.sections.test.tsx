import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createBuiltinPaneDestination, type SelectedPaneDestinationV1 } from '@/components/appShell/panes/model/selectedPaneDestination';
import { EMPTY_PLUGIN_BROWSER_PROJECTION } from '@/sync/domains/plugins/browser/targets';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';

const scopedProjectionSpy = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
const paneState = vi.hoisted(() => ({
    right: {
        isOpen: true,
        activeTabId: 'services' as string | null,
        selectedDestination: null as SelectedPaneDestinationV1 | null,
        tabState: {} as Record<string, unknown>,
    },
    details: {
        isOpen: false,
        activeTabId: null as string | null,
        tabState: {} as Record<string, unknown>,
    },
    bottom: {
        isOpen: false,
        activeTabId: null as string | null,
        tabState: {} as Record<string, unknown>,
    },
}));

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/components/plugins/projection/useScopedPluginUiProjection', () => ({
    useScopedPluginUiProjection: (params: Record<string, unknown>) => {
        scopedProjectionSpy.calls.push(params);
        return {
            pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
            pluginBrowserProjection: EMPTY_PLUGIN_BROWSER_PROJECTION,
            phase: 'current',
            interactionEnabled: true,
            machineId: (params.machineId as string | null | undefined) ?? null,
            serverId: (params.serverId as string | null | undefined) ?? null,
            platform: 'web',
            accountLifetime: null,
        };
    },
}));

// Stub heavy sibling pane views so this contract test measures only ProjectRightPanel / ProjectPageCatalogProvider demand.
vi.mock('@/components/plugins/surfaces', () => ({ PluginSurfacePlacementHost: () => null }));
vi.mock('@/components/plugins/reactNative/PluginReactNativeUnavailable', () => ({ PluginReactNativeUnavailable: () => null }));
vi.mock('./browser/ProjectRightPanelBrowserView', () => ({ ProjectRightPanelBrowserView: () => null }));
vi.mock('./services/ProjectRightPanelServicesView', () => ({ ProjectRightPanelServicesView: () => null }));
vi.mock('@/components/projects/projectSetup/ProjectScriptsBody', () => ({
    ProjectScriptsBody: () => null,
    resolveProjectScriptsWorkspace: () => null,
}));
vi.mock('./ProjectOverviewWidgets', () => ({ ProjectWidgetsPane: () => null }));
vi.mock('./surfaces/ProjectBrowseFilesSurface', () => ({ ProjectFilesPaneSurface: () => null }));
vi.mock('./surfaces/ProjectGitSurface', () => ({ ProjectGitSurface: () => null }));
vi.mock('./surfaces/ProjectTerminalSurface', () => ({ ProjectTerminalSurface: () => null }));
vi.mock('@/components/workspaces/files/intelligence/CodeIntelligencePaneTab', () => ({ CodeIntelligencePaneTab: () => null }));
vi.mock('./ProjectGitActionRailBadge', () => ({
    ProjectGitActionRailBadge: () => null,
    ProjectGitActionRailTooltip: () => null,
}));
vi.mock('@/components/appShell/rightSidebar/RightSidebarActionRail', () => ({ RightSidebarActionRail: () => null }));
vi.mock('@/components/appShell/rightSidebar/appRightSidebarTabs', () => ({
    AppRightSidebarTabSurface: () => null,
    useAppRightSidebarTabInputs: () => ({ browserEnabled: true, localServicesEnabled: true }),
}));
vi.mock('@/components/appShell/rightSidebar/useRightSidebarContentFacts', () => ({
    useRightSidebarContentFacts: () => ({}),
}));
vi.mock('@/components/approvals/useMountedScopeActionCommand', () => ({
    useMountedScopeActionCommand: () => () => {},
}));
vi.mock('@/components/sessions/localServices/useServicesOpenInBrowser', () => ({
    useServicesOpenInBrowser: () => () => {},
}));
vi.mock('@/components/workspaces/reachability/checkoutReachability', () => ({
    CheckoutReachabilityLine: () => null,
    useCheckoutReachability: () => ({ unreachable: false, machineName: 'devbox' }),
    CheckoutReachabilityScope: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/workspaces/reachability/ManagedWorkspaceStoppedState', () => ({
    ManagedWorkspaceStartOfferedBeside: () => null,
}));
vi.mock('@/sync/domains/local/services/inventory/useLocalServiceInventoryRunningCount', () => ({
    useLocalServiceInventoryHasRunningServices: () => false,
}));
vi.mock('./useProjectSurfaceActions', () => ({
    useProjectSurfaceActions: () => ({}),
}));
vi.mock('./useProjectSurfaceController', () => ({
    useProjectSurfaceController: () => ({
        workspaceScope: { workspace: null },
        checkoutWorkspace: null,
    }),
}));
vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: (_scopeId: string, select?: (scope: typeof paneState) => unknown) => ({
        scopeId: 'project:wr_1',
        scopeState: select ? select(paneState) : paneState,
        openRight: vi.fn(),
        closeRight: vi.fn(),
        setRightTab: vi.fn(),
        selectRightDestination: vi.fn(),
        openBottom: vi.fn(),
        closeBottom: vi.fn(),
        setBottomTab: vi.fn(),
    }),
}));
vi.mock('@/components/projects/useProjectContext', () => ({
    ProjectContextProvider: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    useProjectContext: () => ({ policyContext: {} }),
}));
vi.mock('@/components/appShell/plugins/AppShellPluginUiProjection', () => ({
    useAppShellPluginUiDeclarationSources: () => ({
        projection: EMPTY_PLUGIN_UI_PROJECTION,
        accountLifetime: null,
    }),
}));
vi.mock('@/components/appShell/workspace/DestinationInstanceHost', () => ({
    useDestinationPaneScopeId: (fallback: string) => fallback,
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useLocalSearchParams: () => ({}),
    usePathname: () => '/projects/wr_1/overview',
}));
vi.mock('@/components/projects/detail/useProjectRouteActions', () => ({
    useProjectRouteActions: () => ({ navigateToSegment: vi.fn() }),
}));
vi.mock('@/components/projects/detail/useProjectRouteRouterRef', () => ({
    useProjectRouteRouterRef: () => ({ current: { push: vi.fn(), replace: vi.fn() } }),
}));
vi.mock('@/components/appShell/panes/details/useFileTabFront', () => ({
    useActiveDetailsPaneOpen: () => false,
    useActiveTerminalsOpen: () => false,
}));
vi.mock('@/components/appShell/currentUiContext/CurrentUiContextProvider', () => ({
    usePublishCurrentUiContext: () => {},
}));
vi.mock('@/components/appShell/rightSidebar/usePresentedDetailNavigation', () => ({
    PresentedDetailNavigationBoundary: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    usePresentedDetailNavigation: () => ({
        readColumn: () => ({}),
        phoneChrome: null,
    }),
    selectPresentedDetailNavigationItem: () => null,
}));
vi.mock('@/components/navigation/mobile/chrome/bars/ProjectCockpitTabBar', () => ({
    ProjectCockpitTabBar: () => null,
}));
vi.mock('@/components/workspaces/files/intelligence/codeIntelligencePaneStore', () => ({
    useCodeIntelligencePaneProducer: () => null,
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({
        importOriginal,
        overrides: {
            useWorkspaceRefs: () => [],
            useProjectAccountRows: () => null,
            useActiveServerAccountScope: () => null,
            useWorkspaceScmSnapshotError: () => null,
        },
    });
});
vi.mock('@/sync/domains/workspaces/projectAccountRows', () => ({
    useProjectAccountWorkspaceRef: () => null,
}));
vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => 'desktop',
}));
vi.mock('@/text/usePreferredLanguage', () => ({
    usePreferredLanguage: () => 'en',
}));

const { ProjectRightSidebarProvider } = await import('./ProjectRightPanel');
const { ProjectPageCatalogProvider } = await import('@/components/projects/navigation/useProjectPageCatalog');

const workspaceRef = {
    id: 'wr_1',
    serverId: 'srv_1',
    machineId: 'machine_1',
    rootPath: '/repo',
    createdAtMs: 1,
} as const;

describe('ProjectRightPanel and ProjectPageCatalogProvider explicit projection sections (F1)', () => {
    beforeEach(() => {
        scopedProjectionSpy.calls.length = 0;
        paneState.right = { isOpen: true, activeTabId: 'services', selectedDestination: null, tabState: {} };
        paneState.details = { isOpen: false, activeTabId: null, tabState: {} };
        paneState.bottom = { isOpen: false, activeTabId: null, tabState: {} };
    });

    it('passes explicit sections for baseline, plugin, and browser tabs without over-subscribing', async () => {
        const screen = await renderScreen(
            <ProjectRightSidebarProvider
                workspaceRef={workspaceRef}
                scopeId="project:wr_1"
                activeRootPath="/repo"
                onSelectRootPath={() => {}}
            >
                {null}
            </ProjectRightSidebarProvider>,
        );
        try {
            expect(scopedProjectionSpy.calls.length).toBeGreaterThan(0);
            expect(scopedProjectionSpy.calls.every(call => Array.isArray(call.sections))).toBe(true);
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'resourcesById',
            ]);

            paneState.right = {
                isOpen: true,
                activeTabId: 'plugin:demo:panel',
                selectedDestination: {
                    kind: 'plugin',
                    destination: { pluginId: 'demo', localId: 'panel' },
                },
                tabState: {},
            };
            await screen.update(
                <ProjectRightSidebarProvider
                    workspaceRef={workspaceRef}
                    scopeId="project:wr_1"
                    activeRootPath="/repo"
                    onSelectRootPath={() => {}}
                >
                    {null}
                </ProjectRightSidebarProvider>,
            );
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'actionsById',
                'resourcesById',
            ]);

            paneState.right = {
                isOpen: true,
                activeTabId: 'browser',
                selectedDestination: createBuiltinPaneDestination('browser'),
                tabState: {},
            };
            await screen.update(
                <ProjectRightSidebarProvider
                    workspaceRef={workspaceRef}
                    scopeId="project:wr_1"
                    activeRootPath="/repo"
                    onSelectRootPath={() => {}}
                >
                    {null}
                </ProjectRightSidebarProvider>,
            );
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'familiesById.pluginBrowser',
                'actionsById',
                'resourcesById',
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('requests browser sections when selectedDestination is builtin browser even without activeTabId "browser"', async () => {
        paneState.right = {
            isOpen: true,
            activeTabId: null,
            selectedDestination: { kind: 'builtin', id: 'browser' },
            tabState: {},
        };
        const screen = await renderScreen(
            <ProjectRightSidebarProvider
                workspaceRef={workspaceRef}
                scopeId="project:wr_1"
                activeRootPath="/repo"
                onSelectRootPath={() => {}}
            >
                {null}
            </ProjectRightSidebarProvider>,
        );
        try {
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'familiesById.pluginBrowser',
                'actionsById',
                'resourcesById',
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('requests plugin sections for legacy persisted plugin activeTabId without selectedDestination', async () => {
        paneState.right = {
            isOpen: true,
            activeTabId: 'plugin:foo',
            selectedDestination: null,
            tabState: {},
        };
        const screen = await renderScreen(
            <ProjectRightSidebarProvider
                workspaceRef={workspaceRef}
                scopeId="project:wr_1"
                activeRootPath="/repo"
                onSelectRootPath={() => {}}
            >
                {null}
            </ProjectRightSidebarProvider>,
        );
        try {
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'actionsById',
                'resourcesById',
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('passes explicit sections ["familiesById.pluginUi"] from ProjectPageCatalogProvider', async () => {
        const screen = await renderScreen(
            <ProjectPageCatalogProvider
                workspaceRef={workspaceRef}
                activeRootPath="/repo"
            >
                {null}
            </ProjectPageCatalogProvider>,
        );
        try {
            expect(scopedProjectionSpy.calls.length).toBeGreaterThan(0);
            expect(scopedProjectionSpy.calls.every(call => Array.isArray(call.sections))).toBe(true);
            expect(scopedProjectionSpy.calls.at(-1)?.sections).toEqual(['familiesById.pluginUi']);
        } finally {
            await screen.unmount();
        }
    });
});
