import * as React from 'react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/platform/responsive', async importOriginal => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => deviceType };
});

import { installSessionDetailsPanelCommonModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createMachineFixture, renderScreen as renderPanelScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { PaneRegionProvider } from '@/components/appShell/panes/paneRegion';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { PresentedDetailNavigationProvider, usePresentedDetailNavigationChrome } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import { PluginSurfacePlacementHost } from '@/components/plugins/surfaces';
import type { BoundPluginSurfaceBinding } from '@/components/plugins/surfaces/boundPluginSurfaceController';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import type { DetailsTabState } from '../workspace/detailsWorkspaceTypes';
import { createPluginDetailsDestinationTab, createPluginDetailsDestinationSurfaceRenderer, PluginDetailsDestinationLaunchScope } from './pluginDetailsDestination';
import { DetailsSurfaceTabLifetimeScope } from '../workspace/detailsTabLifetime';

let deviceType: 'phone' | 'desktop' = 'phone';
installSessionDetailsPanelCommonModuleMocks();
const runtime = installSessionPaneRuntimeTestHarness({ sessionId: 'session-1' });

beforeEach(() => {
    deviceType = 'phone';
    const machine = createMachineFixture({ id: 'machine-1' });
    storage.getState().applyMachines([machine]);
    storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId, [runtime.serverId]: [machine] } });
});

function createFixture() {
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: 'com.example.viewer', destinationId: 'workspace-file', rendererId: 'workspace-file-renderer',
        container: 'detailsTab', target: { kind: 'session', sessionIdPath: '/session/id' }, instancePolicy: 'multiple',
    });
    if (!binding) throw new Error('details-tab binding fixture must be admitted');
    const placement = {
        id: 'surfacePlacement:com.example.viewer:workspace-file', pluginId: 'com.example.viewer',
        occurrenceId: 'com-example-viewer-occurrence', contributionKind: 'surfacePlacement' as const,
        descriptorId: 'workspace-file', binding, target: binding.target,
        renderer: { kind: 'reactNative' as const, contributionId: 'workspace-file-renderer' },
        display: { developerFallback: 'Workspace file viewer' },
        availability: { state: 'available' as const, reason: 'available', diagnostics: [] }, headerActions: [],
        hostOrigin: { machineId: 'machine-1', serverId: runtime.serverId, phase: 'current' as const, interactionEnabled: true,
            executionOrigin: { serverIdentityId: 'srv_account_one', materializationRef: { pluginId: 'com.example.viewer', machineId: 'machine-1', materializationId: 'viewer-install-1' } } },
    } satisfies PluginUiSurfacePlacementProjection;
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 4, surfacePlacementsById: { [placement.id]: placement } } satisfies PluginUiProjectionModel;
    const tab: DetailsTabState = { ...createPluginDetailsDestinationTab({ destination: { pluginId: 'com.example.viewer', localId: 'workspace-file' }, instanceKey: 'file-instance-1', title: 'Workspace file viewer' }), isPinned: true, isPreview: false };
    const details: DetailsSurfaceRenderInputV1 = {
        tab, descriptor: { surfaceId: 'session:session-1:details:plugin-file', resourceKey: 'pluginDetailsDestination:plugin-file', scope: { kind: 'session', sessionId: 'session-1', serverId: runtime.serverId, machineId: 'machine-1' }, region: 'details', status: 'available' },
        scope: { kind: 'session', sessionId: 'session-1', serverId: runtime.serverId, machineId: 'machine-1' }, region: 'details', active: true, callbacks: {},
    };
    const renderer = createPluginDetailsDestinationSurfaceRenderer({ targetKind: 'session', projection,
        mount: { sessionId: 'session-1', machineId: 'machine-1', serverId: runtime.serverId, platform: 'web', projectionPhase: 'current', projectionInteractionEnabled: true } });
    return { placement, projection, details, renderer };
}

function PageChrome(props: { children: React.ReactNode }) {
    return <NavigationTitleChromeProvider showsTitle showsBack={false} publisher={{ namesPage: true }}>
        <PaneRegionProvider region="details">{props.children}</PaneRegionProvider>
    </NavigationTitleChromeProvider>;
}

describe('plugin Details page navigation', () => {
    it('publishes the mounted plugin page over the phone Details model and withdraws on close', async () => {
        const { details, placement, renderer } = createFixture();
        const published: { current: ReturnType<typeof usePresentedDetailNavigationChrome> } = { current: null };
        function Observer() { published.current = usePresentedDetailNavigationChrome(); return null; }
        const render = (active: boolean) => <PresentedDetailNavigationProvider><PageChrome>
            <Observer />
            <PluginDetailsDestinationLaunchScope scopeId="session:session-1" accountLifetime={captureActiveServerAccountScopeLifetime()}>
                <DetailsSurfaceTabLifetimeScope scopeId="session:session-1" tabKey={details.tab.key}>
                    {renderer.render({ ...details, active })}
                </DetailsSurfaceTabLifetimeScope>
            </PluginDetailsDestinationLaunchScope>
        </PageChrome></PresentedDetailNavigationProvider>;
        const screen = await renderPanelScreen(render(true), { wrapper: runtime.Wrapper });
        const host = screen.findByType(PluginSurfacePlacementHost);
        const setPageNavigation = (host.props.binding as BoundPluginSurfaceBinding).mountedHostApiHandlers?.setPageNavigation;
        expect(setPageNavigation).toBeDefined();
        await act(async () => {
            setPageNavigation?.({
                version: 1,
                requestId: 'publish-details-navigation',
                method: 'setPageNavigation',
                surface: {
                    pluginId: placement.pluginId, contributionId: placement.renderer.contributionId,
                    surfaceId: details.descriptor.surfaceId, sessionId: 'session-1',
                    placement: 'sessionPane', platform: 'web', channel: 'development',
                    resourceScope: [], diagnostics: [],
                },
                payload: { navigation: { pageKind: { pluginId: 'com.example.viewer', localId: 'workspace-file' }, value: 'primary', items: [{ kind: 'page', value: 'primary', title: 'Primary', phonePlacement: 'bar' }] } },
            });
        });
        expect(published.current?.identity).toBe('com.example.viewer/workspace-file');
        expect(published.current?.activeId).toBe('primary');
        // A press in the page's own tabs answers from this page, not from the one it covers.
        const owner = (screen.findByType(PluginSurfacePlacementHost).props.binding as BoundPluginSurfaceBinding).scopeActionOwner;
        expect(owner?.kind === 'shell.columns' ? owner.columns.main?.().tabs : null).toEqual(['primary']);
        await screen.update(render(false));
        expect(published.current).toBeNull();
    });

    it('keeps wide beside-Details mounts from publishing page navigation', async () => {
        deviceType = 'desktop';
        const { details, renderer } = createFixture();
        let published: ReturnType<typeof usePresentedDetailNavigationChrome> = null;
        function Observer() { published = usePresentedDetailNavigationChrome(); return null; }
        const screen = await renderPanelScreen(<PresentedDetailNavigationProvider><PageChrome><Observer />
            <PluginDetailsDestinationLaunchScope scopeId="session:session-1" accountLifetime={captureActiveServerAccountScopeLifetime()}>
                <DetailsSurfaceTabLifetimeScope scopeId="session:session-1" tabKey={details.tab.key}>{renderer.render(details)}</DetailsSurfaceTabLifetimeScope>
            </PluginDetailsDestinationLaunchScope>
        </PageChrome></PresentedDetailNavigationProvider>, { wrapper: runtime.Wrapper });
        const host = screen.findByType(PluginSurfacePlacementHost);
        // Without the method the plugin draws its own tabs, as it did.
        expect((host.props.binding as BoundPluginSurfaceBinding | undefined)?.mountedHostApiHandlers?.setPageNavigation).toBeUndefined();
        expect(published).toBeNull();
    });
});
