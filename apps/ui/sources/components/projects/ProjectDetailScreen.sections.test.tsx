import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { EMPTY_PLUGIN_BROWSER_PROJECTION } from '@/sync/domains/plugins/browser/targets';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import type { DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scopedProjectionCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const paneState = vi.hoisted(() => ({
    right: {
        isOpen: false,
        activeTabId: null as string | null,
        selectedDestination: null as { kind: 'plugin' | 'builtin'; id?: string; destination?: { pluginId: string; localId: string } } | null,
        tabState: {} as Record<string, unknown>,
    },
    bottom: {
        isOpen: false,
        activeTabId: null as string | null,
        selectedDestination: null as { kind: 'plugin' | 'builtin'; id?: string; destination?: { pluginId: string; localId: string } } | null,
        tabState: {} as Record<string, unknown>,
    },
    details: {
        isOpen: true,
        tabs: [] as DetailsTabState[],
        activeTabKey: null as string | null,
        overlay: null as Record<string, unknown> | null,
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        View: React.forwardRef((props: any, ref: any) => React.createElement('View', { ...props, ref }, props.children)),
        Pressable: (props: any) => React.createElement('Pressable', props, props.children),
        Dimensions: { get: () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 }) },
    });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/components/plugins/projection/useScopedPluginUiProjection', () => ({
    useScopedPluginUiProjection: (params: Record<string, unknown>) => {
        scopedProjectionCalls.push(params);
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
        openDetailsTab: vi.fn(),
        closeDetails: vi.fn(),
        closeDetailsTab: vi.fn(),
        pinDetailsTab: vi.fn(),
        unpinDetailsTab: vi.fn(),
        replaceDetailsTab: vi.fn(),
        openDetailsOverlay: vi.fn(),
        overlayFocusReturnCaptureProps: {},
    }),
}));

vi.mock('@/components/appShell/panes/hooks/useAppPaneScopeLayout', () => ({
    useOptionalAppPaneScopeLayout: () => null,
}));

vi.mock('@/components/projects/detail/PluginProjectPageBody', () => ({
    ProjectPagePaneScopeHost: () => null,
}));
vi.mock('@/components/projects/navigation/useProjectPageCatalog', () => ({
    ProjectPageCatalogProvider: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/projects/detail/ProjectRightPanel', () => ({
    ProjectRightPanel: () => null,
    ProjectRightSidebarProvider: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    ProjectRightSidebarRail: () => null,
}));
vi.mock('@/components/workspaceCockpit/project/ProjectCockpitShell', () => ({
    ProjectCockpitShell: () => null,
}));
vi.mock('@/components/projects/shell/ProjectShellHeaderHost', () => ({
    ProjectShellHeaderHost: () => null,
    ProjectPhoneCheckoutRow: () => null,
}));
vi.mock('@/components/atmosphere/ProjectAtmosphereFrame', () => ({
    ProjectAtmosphereFrame: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/appShell/panes/details/DetailsPaneSlot', () => ({
    DetailsPaneSlotHost: ({ renderHost }: { renderHost: (args: { main: React.ReactNode; details: null; onCloseDetails: () => void }) => React.ReactNode }) =>
        renderHost({ main: null, details: null, onCloseDetails: () => {} }),
    DetailCompanionPane: () => null,
}));
vi.mock('@/components/appShell/panes/details/DetailsPaneHost', () => ({
    DetailsPaneContentView: () => null,
}));
vi.mock('@/components/appShell/panes/details/workspace/DetailsSplitWorkspace', () => ({
    DetailsSplitWorkspace: () => null,
}));
vi.mock('@/components/projects/detail/useWorkspaceRefById', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/projects/detail/useWorkspaceRefById')>(),
    useAddressedWorkspaceRefResolutionById: () => ({ kind: 'resolved', ref: {
        id: 'wr_1',
        serverId: 'srv_1',
        machineId: 'machine_1',
        rootPath: '/repo',
        createdAtMs: 1,
        lastOpenedAtMs: null,
        label: null,
    }, checkoutSelection: { workspaceRefs: [], addressedLifetime: null, preferenceKeys: null } }),
}));
vi.mock('@/components/projects/detail/useProjectRouteActions', () => ({
    useProjectRouteActions: () => ({ navigateToSegment: vi.fn() }),
}));
vi.mock('@/components/projects/detail/useForgetAttachedWorkspaceAction', () => ({
    useForgetAttachedWorkspaceAction: () => null,
}));
vi.mock('@/components/projects/useProjectContext', () => ({
    useProjectContext: () => ({ scope: { serverId: 'srv_1' }, target: null, policyContext: {} }),
}));
vi.mock('@/components/projects/detail/useProjectSurfaceController', () => ({
    useProjectSurfaceController: () => ({
        workspaceScope: { serverId: 'srv_1', machineId: 'machine_1', rootPath: '/repo' },
        checkoutWorkspace: null,
        navigateToSurface: vi.fn(),
    }),
}));
vi.mock('@/components/projects/detail/useProjectSurfaceActions', () => ({
    useProjectSurfaceActions: () => ({
        revealInFilesTree: vi.fn(),
        openChanges: vi.fn(),
        openFileInDetails: vi.fn(),
        openFileInDetailsPinned: vi.fn(),
        openReviewAllChanges: vi.fn(),
    }),
}));
vi.mock('@/components/projects/useProjectNewSessionAction', () => ({
    useProjectNewSessionAction: () => ({ open: vi.fn() }),
}));
vi.mock('@/components/workspaces/scm/worktrees/useResolvedRepoWorktreeSelection', () => ({
    useResolvedRepoWorktreeSelection: () => ({
        resolvedRootPath: '/repo',
        resolvedWorktreeId: null,
        requestedRootPath: '/repo',
        didRecoverMissingWorktree: false,
        availableWorktrees: [],
    }),
}));
vi.mock('@/components/workspaces/files/useWorkspaceFileWriteTabPresentation', () => ({
    useWorkspaceFileWriteTabPresentation: () => () => null,
}));
vi.mock('@/components/browser/surfaces/useOpenBrowserTargetInWorkspace', () => ({
    useOpenBrowserTargetInWorkspace: () => vi.fn(),
}));
vi.mock('@/components/browser/surfaces/useBrowserSurfaceHostProps', () => ({
    resolveBrowserSurfacePlatform: () => 'web',
    useBrowserSurfaceHostProps: () => ({
        localServicePreviewServerId: 'srv_1',
        launchpadRows: [],
        localServiceTargets: [],
        launchpadRefreshStatus: 'idle',
        launchpadRefreshError: null,
        onRefreshLaunchpad: vi.fn(),
    }),
}));
vi.mock('@/components/browser/surfaces/BrowserScopedWorkspace', () => ({
    BrowserScopedWorkspace: () => null,
}));
vi.mock('@/components/sessions/browser/useSessionBrowserContextProductModel', () => ({
    useSessionBrowserContextProductModel: () => null,
}));
vi.mock('@/components/sessions/browser/sessionBrowserRecordingRuntime', () => ({
    useSessionBrowserRecordingRuntime: () => null,
}));
vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineTarget: () => ({ machineId: 'machine_1' }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => 'srv_1',
}));
vi.mock('@/components/sessions/localServices/DetectedLocalServicesPane', () => ({
    DetectedLocalServicesPane: () => null,
}));
vi.mock('@/components/sessions/localServices/useLocalServiceLiveFeeds', () => ({
    useLocalServiceLiveFeeds: () => ({
        inventoryState: null,
        launcherState: null,
        refresh: vi.fn(),
        applyLauncherSnapshot: vi.fn(),
    }),
}));
vi.mock('@/components/sessions/localServices/useLocalServiceEntryActions', () => ({
    useLocalServiceEntryActions: () => ({
        handlers: {},
        logOccurrence: null,
        dismissServiceLogs: vi.fn(),
        viewerAccountId: null,
        review: null,
    }),
}));
vi.mock('@/components/sessions/localServices/useLocalServicePublicPreviewFeature', () => ({
    useLocalServicePresentationFeatures: () => ({
        localServicesArm: 'available',
        publicPreviewStatusEnabled: false,
        publicPreviewCapabilityDisabledReasons: [],
    }),
}));
vi.mock('@/components/sessions/model/useMachinePresenceSummary', () => ({
    useMachinePresenceSummary: () => ({ sentenceName: 'Dev' }),
}));
vi.mock('@/hooks/session/useSessionWorkspaceTarget', () => ({
    useSessionWorkspaceTarget: () => null,
}));
vi.mock('@/components/inbox/actionOperations/projectCommandOutputHost', () => ({
    useProjectCommandOutputHostScope: () => null,
}));
vi.mock('@/components/plugins/surfaces', () => ({
    PluginInlineSurfaceHost: () => null,
    PluginSurfacePlacementStack: () => null,
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useIsFocused: () => true,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/components/appShell/workspace/DestinationInstanceHost', () => ({
    useDestinationPaneScopeId: (fallback: string) => fallback,
    useDestinationParamsSelector: <T,>(select: (params: Readonly<Record<string, string>>) => T) => select({}),
}));
vi.mock('@/components/appShell/currentUiContext/CurrentUiContextCommands', () => ({
    useCurrentUiContextLocalCommands: () => {},
}));
vi.mock('@/components/navigation/mobile/chrome/pageMenuActions', () => ({
    usePublishDetailPageMenuActions: () => {},
}));
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useWorkspaceRefs: () => [],
        useWorkspaceReviewCommentsDrafts: () => [],
    });
});
vi.mock('@/sync/store/hooks', () => ({
    useActiveServerAccountScopeLifetime: () => null,
}));
vi.mock('@/sync/domains/workspaces/projectAccountRows', () => ({
    useProjectAccountWorkspaceRef: () => null,
}));
vi.mock('@/sync/domains/state/projectSelectionUiState', () => ({
    useProjectSelectionUiState: () => ({ activeRootPath: null, worktreeId: null }),
    persistProjectSelectionUiState: vi.fn(),
}));
vi.mock('@/components/projects/panes/useWorkspaceDetailsMachineName', () => ({
    useWorkspaceDetailsMachineName: () => 'Dev',
}));
vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => 'desktop',
}));
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
    useLayoutPresentationActive: () => true,
}));

const { ProjectDetailScreen } = await import('./ProjectDetailScreen');
const { WorkspaceDetailsPanel } = await import('./panes/WorkspaceDetailsPanel');
const { ProjectScmPullRequestSurface } = await import('@/components/workspaces/scm/update/ScmPullRequestSurface');
const { LocalServicesSurfaceHost } = await import('@/components/sessions/localServices/LocalServicesSurfaceHost');
const { BrowserMobileSurfaceScreen } = await import('@/components/browser/surfaces/BrowserMobileSurfaceScreen');

const workspaceRef = {
    id: 'wr_1',
    serverId: 'srv_1',
    machineId: 'machine_1',
    rootPath: '/repo',
    createdAtMs: 1,
    lastOpenedAtMs: null,
    label: null,
} as const;

describe('Remaining scoped plugin UI projection callers pass exact minimal sections (A2)', () => {
    beforeEach(() => {
        scopedProjectionCalls.length = 0;
        paneState.right = { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} };
        paneState.bottom = { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} };
        paneState.details = { isOpen: true, tabs: [], activeTabKey: null, overlay: null };
    });

    it('narrows ProjectDetailScreen sections to pluginUi by default and widens only when a plugin pane or selected details overlay is open', async () => {
        const screen = await renderScreen(<ProjectDetailScreen workspaceRefId="wr_1" />);
        try {
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual(['familiesById.pluginUi']);

            paneState.right = {
                isOpen: true,
                activeTabId: 'plugin:demo:panel',
                selectedDestination: { kind: 'plugin', destination: { pluginId: 'demo', localId: 'panel' } },
                tabState: {},
            };
            await screen.update(<ProjectDetailScreen workspaceRefId="wr_1" page="code" />);
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'actionsById',
                'resourcesById',
            ]);

            paneState.right = { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} };
            paneState.details = {
                isOpen: true,
                tabs: [],
                activeTabKey: null,
                overlay: { kind: 'pluginOverlay' },
            };
            await screen.update(<ProjectDetailScreen workspaceRefId="wr_1" page="code" selectedPaneTabKey="details:tab_1" />);
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'actionsById',
                'resourcesById',
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('narrows WorkspaceDetailsPanel sections by open tab/overlay kind (file vs plugin vs browser)', async () => {
        paneState.details = {
            isOpen: true,
            activeTabKey: 'file:README.md',
            tabs: [{
                key: 'file:README.md',
                kind: 'file',
                title: 'README.md',
                isPreview: false,
                isPinned: false,
                resource: { kind: 'file', path: 'README.md' },
            }],
            overlay: null,
        };
        const screen = await renderScreen(<WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId="project:wr_1" />);
        try {
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual(['familiesById.pluginUi']);

            paneState.details = {
                isOpen: true,
                activeTabKey: 'plugin:demo:detail',
                tabs: [{
                    key: 'plugin:com.example.demo:detail',
                    kind: 'plugin',
                    title: 'Demo',
                    isPreview: false,
                    isPinned: false,
                    resource: { kind: 'pluginDetailsDestination', destination: { pluginId: 'com.example.demo', localId: 'detail' } },
                }],
                overlay: null,
            };
            await screen.update(<WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId="project:wr_1" activeRootPath="/repo/sub" />);
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'actionsById',
                'resourcesById',
            ]);

            paneState.details = {
                isOpen: true,
                activeTabKey: 'browser:launchpad',
                tabs: [{
                    key: 'browser:launchpad',
                    kind: 'browser',
                    title: 'Browser',
                    isPreview: false,
                    isPinned: false,
                    resource: { kind: 'browser-view', mode: 'launchpad', browserSessionId: 'bs_1' },
                }],
                overlay: null,
            };
            await screen.update(<WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId="project:wr_1" activeRootPath="/repo/sub2" />);
            expect(scopedProjectionCalls.at(-1)?.sections).toEqual([
                'familiesById.pluginUi',
                'familiesById.pluginBrowser',
                'actionsById',
                'resourcesById',
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('passes exact minimal sections from ProjectScmPullRequestSurface, LocalServicesSurfaceHost, and BrowserMobileSurfaceScreen', async () => {
        const prScreen = await renderScreen(
            <ProjectScmPullRequestSurface
                serverId="srv_1"
                machineId="machine_1"
                pullRequest={{ number: 1, title: 'PR', url: 'https://example.test/pr/1', state: 'open' } as any}
                fallback={null}
            />,
        );
        expect(scopedProjectionCalls.at(-1)?.sections).toEqual(['familiesById.pluginUi']);
        await prScreen.unmount();

        const servicesScreen = await renderScreen(
            <LocalServicesSurfaceHost machineId="machine_1" serverId="srv_1" testID="local-services" />,
        );
        expect(scopedProjectionCalls.at(-1)?.sections).toEqual(['familiesById.pluginUi', 'resourcesById']);
        await servicesScreen.unmount();

        const browserScreen = await renderScreen(
            <BrowserMobileSurfaceScreen sessionId="sess_1" serverId="srv_1" />,
        );
        expect(scopedProjectionCalls.at(-1)?.sections).toEqual([
            'familiesById.pluginUi',
            'familiesById.pluginBrowser',
            'actionsById',
            'resourcesById',
        ]);
        await browserScreen.unmount();
    });
});
