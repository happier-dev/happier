import * as React from 'react';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, flattenTestStyle, renderScreen as renderPanelScreen } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import type { SelectedPaneDestinationV1 } from '@/components/appShell/panes/model/selectedPaneDestination';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    type PluginUiProjectionModel,
    type PluginUiSurfacePlacementProjection,
} from '@/sync/domains/plugins/ui/projection';
import { selectPluginDestinationSurfacePlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    PluginSurfaceDestinationNavigationBindingProvider,
    PluginSurfacePaneLaunchScope,
    usePluginSurfaceDestinationNavigationBinding,
    usePluginSurfaceDestinationNavigationBindingForScope,
    useRegisterPluginSurfaceDestinationNavigationOwner,
    type PluginSurfaceDestinationNavigationBinding,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import {
    APP_PANE_SCOPE_ID,
    useOpenAppRightSidebarTab,
    useAppScopeRightSidebarDestinationHandler,
} from './appScopeRightSidebarNavigation';
import type { RightSidebarRailAction } from './RightSidebarActionRail';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginSidebarResourceContext } from '@/components/plugins/surfaces/pluginSurfaceMountBinding';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const endpointConnectivityState = vi.hoisted(() => ({
    status: 'online' as 'online' | 'offline',
}));
const paneScopeSeed = vi.hoisted(() => ({
    activeTabId: null as string | null,
    selectedDestination: null as SelectedPaneDestinationV1 | null,
}));
const accountLifetimeState = vi.hoisted(() => ({
    lifetime: null as ActiveServerAccountScopeLifetime | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        View: (props: any) => React.createElement('View', props, props.children),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

/** The last props the mount received for a given placement descriptor. */
const homeReads: string[] = [];
const runtime = installSessionPaneRuntimeTestHarness({ scopeId: APP_PANE_SCOPE_ID,
    onHttpRequest: url => { homeReads.push(new URL(String(url)).pathname); } });
let mountedScreen: Awaited<ReturnType<typeof renderPanelScreen>> | null = null;
let ActualSurfaceHost: typeof import('@/components/plugins/surfaces')['PluginSurfacePlacementHost'];
type SurfaceMountProps = React.ComponentProps<typeof import('@/components/plugins/surfaces')['PluginSurfacePlacementHost']>;

function latestMountFor(descriptorId: string): SurfaceMountProps | null {
    // The component query preserves the mounted surface's real public props.
    return mountedScreen?.tree.findAllByType<typeof ActualSurfaceHost>(ActualSurfaceHost)
        .find(node => node.props.placement?.descriptorId === descriptorId)?.props ?? null;
}

function AppScopeTestWrapper({ children }: React.PropsWithChildren) {
    return <runtime.Wrapper><AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: null, pluginBrowserProjection: null, phase: 'current',
        interactionEnabled: true, machineId: 'machine-a', serverId: runtime.serverId, platform: 'web',
        accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
        reloadConnectedAccountProjection: () => {},
    }}>{children}</AppShellPluginUiProjectionValueProvider></runtime.Wrapper>;
}

async function renderScreen(element: React.ReactElement) {
    const screen = await renderPanelScreen(<React.Fragment />, { wrapper: AppScopeTestWrapper });
    await act(async () => {
        if (paneScopeSeed.activeTabId) runtime.pane.openRight({ tabId: paneScopeSeed.activeTabId });
        if (paneScopeSeed.selectedDestination) runtime.pane.selectRightDestination(paneScopeSeed.selectedDestination);
    });
    mountedScreen = screen;
    await screen.update(element);
    return screen;
}


vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});


const routerState = vi.hoisted(() => ({ pathname: '/settings/plugins' }));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => routerState.pathname }).module;
});

function createAppSidebarPlacement(input: Readonly<{
    descriptorId: string;
    rendererId: string;
    order: number;
    availability?: PluginUiSurfacePlacementProjection['availability'];
}>): PluginUiSurfacePlacementProjection {
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: 'acme.preview',
        destinationId: input.descriptorId,
        rendererId: input.rendererId,
        container: 'rightSidebarTab',
        target: { kind: 'app' },
    });
    if (!binding) {
        throw new Error('test fixture must use an admitted V2 destination binding');
    }
    return {
        id: `surfacePlacement:acme.preview:${input.descriptorId}`,
        pluginId: 'acme.preview',
        occurrenceId: 'acme-preview-occurrence',
        contributionKind: 'surfacePlacement',
        descriptorId: input.descriptorId,
        binding,
        target: { kind: 'app' },
        renderer: { kind: 'host', rendererId: input.rendererId },
        display: { developerFallback: `Acme ${input.descriptorId}` },
        availability: input.availability ?? { state: 'available', reason: 'available', diagnostics: [] },
        headerActions: [],
        order: input.order,
    };
}

function executionOrigin(input: Readonly<{
    machineId: string;
    materializationId: string;
}>): PluginMachineExecutionOriginV1 {
    return PluginMachineExecutionOriginV1Schema.parse({
        // An advertised Home identity is not the device-local server profile id.
        serverIdentityId: runtime.serverIdentityId,
        materializationRef: {
            pluginId: 'acme.preview',
            machineId: input.machineId,
            materializationId: input.materializationId,
        },
    });
}

function withSelectedContributionOrigin(
    placement: PluginUiSurfacePlacementProjection,
    input: Readonly<{
        generation: number;
        machineId: string;
        materializationId: string;
    }>,
): PluginUiSurfacePlacementProjection {
    return Object.freeze({
        ...placement,
        hostOrigin: Object.freeze({
            serverId: runtime.serverId,
            machineId: input.machineId,
            phase: 'current',
            interactionEnabled: true,
            executionOrigin: executionOrigin(input),
        }),
    });
}


const appSidebarPlacement = createAppSidebarPlacement({
    descriptorId: 'app-panel',
    rendererId: 'descriptor-panel',
    order: 10,
});
const appDetailPlacement = createAppSidebarPlacement({
    descriptorId: 'detail-panel',
    rendererId: 'detail-panel',
    order: 20,
});

function projectionWith(...placements: readonly PluginUiSurfacePlacementProjection[]): PluginUiProjectionModel {
    return {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: 1,
        surfacePlacementsById: Object.fromEntries(placements.map((placement) => [placement.id, placement])),
    };
}

/**
 * Mirrors the shell's app-target navigation boundary: the one binding, the
 * app-lifetime pane handoff scope, and the app-lifetime `rightSidebarTab`
 * owner. The sidebar leaf below it registers nothing of its own.
 */
function AppScopeRightSidebarNavigationOwner(): null {
    const binding = usePluginSurfaceDestinationNavigationBinding();
    const handler = useAppScopeRightSidebarDestinationHandler();
    const owner = React.useMemo(() => ({
        container: 'rightSidebarTab' as const,
        handler,
    }), [handler]);
    useRegisterPluginSurfaceDestinationNavigationOwner(owner, binding);
    return null;
}

function AppTargetNavigationScope(props: React.PropsWithChildren<Readonly<{
    projection: PluginUiProjectionModel;
    onBinding?: (binding: PluginSurfaceDestinationNavigationBinding) => void;
}>>): React.ReactElement {
    const binding = usePluginSurfaceDestinationNavigationBindingForScope({
        placements: selectPluginDestinationSurfacePlacements(props.projection),
        settingsPages: Object.values(props.projection.settingsPagesById),
        targetKind: 'app',
        accountLifetime: accountLifetimeState.lifetime,
    });
    const { onBinding } = props;
    React.useEffect(() => { onBinding?.(binding); }, [binding, onBinding]);
    return (
        <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
            <PluginSurfacePaneLaunchScope>
                <AppScopeRightSidebarNavigationOwner />
                {props.children}
            </PluginSurfacePaneLaunchScope>
        </PluginSurfaceDestinationNavigationBindingProvider>
    );
}

/**
 * Drive the mounted surface through the REAL bound controller and the REAL
 * public React Native host-API adapter.
 *
 * §3.1: this sidebar no longer composes a Host API — it hands the bound
 * controller the one fact it owns, its destination selector. The composed proof
 * therefore builds the controller from the facts the sidebar actually passed to
 * the mount (exactly as `PluginSurfaceHost` does), so a sidebar that stopped
 * supplying `openSurface`, or supplied it for the wrong placement, fails here.
 */
async function createMountedHostApiClient(descriptorId: string) {
    const mount = latestMountFor(descriptorId);
    expect(mount?.binding, 'the sidebar must hand its facts to the bound controller').toBeTruthy();
    if (!mount?.binding) throw new Error('Expected an actual mounted plugin surface binding');
    const { createBoundPluginSurfaceController } = await import(
        '@/components/plugins/surfaces/boundPluginSurfaceController'
    );
    const { createCanonicalPluginReactNativeHostApiAdapter } = await import(
        '@/components/plugins/reactNative/hostApi'
    );
    const controller = createBoundPluginSurfaceController({
        facts: {
            pluginId: mount.placement.pluginId,
            contributionId: mount.placement.descriptorId,
            surfaceId: mount.placement.id,
            placement: 'rightSidebarSurface',
            platform: 'web',
            accountLifetime: accountLifetimeState.lifetime,
            interactionEnabled: endpointConnectivityState.status === 'online',
            // This composed sidebar proof supplies no daemon transport fact.
            // `openSurface` is placement-local, so it must remain available
            // without pretending that daemon Action/Resource transport exists.
            daemonInteractionEnabled: false,
        },
        binding: mount.binding,
    });
    return createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({
            mount: {
                kind: 'destination',
                destination: {
                    pluginId: mount.placement.pluginId,
                    localId: mount.placement.descriptorId,
                },
                container: 'rightSidebarTab',
            },
            target: { kind: 'app' },
        }),
        requestSurface: controller.surfaceContext,
        handleRequest: controller.hostApi.handleRequest,
        installedMethods: controller.hostApi.installedMethods,
    });
}

describe('AppScopeRightSidebar', () => {
    beforeEach(async () => {
        endpointConnectivityState.status = 'online';
        mountedScreen = null;
        paneScopeSeed.activeTabId = null;
        paneScopeSeed.selectedDestination = null;
        routerState.pathname = '/settings/plugins';
        accountLifetimeState.lifetime = captureActiveServerAccountScopeLifetime();
        ({ PluginSurfacePlacementHost: ActualSurfaceHost } = await import('@/components/plugins/surfaces'));
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-a', activeAt: Date.now() })]);
    });

    it('asks the Home for the Account census and opens the in-page rail only once the census names App tabs', async () => {
        const { AppScopePaneHost } = await import('@/components/appShell/panes/AppScopePaneHost');
        const { PANE_ACTION_RAIL_WIDTH } = await import('@/components/appShell/panes/PaneActionRailContext');
        // Every state keeps a Machine nobody has asked: its catalog stays establishing while the page is open.
        const scene = (state: 'pending' | 'filled' | 'empty') => (
            <AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection: state === 'filled' ? projectionWith(appSidebarPlacement) : null,
                pluginBrowserProjection: null,
                phase: state === 'filled' ? 'current' : 'establishing',
                hasEstablishingMembers: true,
                accountCensusPending: state === 'pending',
                interactionEnabled: state === 'filled',
                machineId: 'machine-a',
                serverId: runtime.serverId,
                platform: 'web',
                accountLifetime: accountLifetimeState.lifetime,
                clientExecutableActivation: { status: 'ready' },
                reloadClientExecutables() {},
                reloadConnectedAccountProjection() {},
            }}>
                <AppScopePaneHost paneScopeId={APP_PANE_SCOPE_ID} main={<div data-testid="team-detail" />} />
            </AppShellPluginUiProjectionValueProvider>
        );
        homeReads.length = 0;
        const screen = await renderScreen(scene('pending'));
        try {
            const readRailWidth = () => {
                const rail = screen.findHostByTestId('pane-action-rail-column');
                if (!rail) return 0;
                const style = flattenTestStyle(rail.props.style);
                return style.display === 'none' ? 0 : style.width;
            };
            const pendingWidth = readRailWidth();
            await screen.update(scene('filled'));
            expect(screen.findByTestId('app-scope-right-sidebar-rail:more')).not.toBeNull();
            // No tab is known to exist while the census is pending, so the page keeps its full width until one does.
            expect([pendingWidth, readRailWidth()]).toEqual([0, PANE_ACTION_RAIL_WIDTH]);
            await screen.update(scene('empty'));
            expect.soft(readRailWidth()).toBe(0);
            await waitForHomeGovernance(() => {
                expect(homeReads).toContain(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']);
            });
        } finally { await screen.unmount(); }
    });

    it('gives its slot up while the census is pending when every App tab it already knows rests in More', async () => {
        const { AppScopeRightSidebarActionRail, AppScopeRightSidebarProvider } = await import('./AppScopeRightSidebar');
        const { PaneActionRailContext } = await import('@/components/appShell/panes/PaneActionRailContext');
        const onVacantChange = vi.fn();
        const screen = await renderScreen(
            <AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection: projectionWith(appSidebarPlacement),
                pluginBrowserProjection: null,
                phase: 'establishing',
                hasEstablishingMembers: true,
                accountCensusPending: true,
                interactionEnabled: false,
                machineId: 'machine-a',
                serverId: runtime.serverId,
                platform: 'web',
                accountLifetime: accountLifetimeState.lifetime,
                clientExecutableActivation: { status: 'ready' },
                reloadClientExecutables() {},
                reloadConnectedAccountProjection() {},
            }}>
                <PaneActionRailContext.Provider value={{ visible: true, contentWidthPx: 1000, onVacantChange }}>
                    <AppScopeRightSidebarProvider scopeId={APP_PANE_SCOPE_ID}>
                        <AppScopeRightSidebarActionRail scopeId={APP_PANE_SCOPE_ID} />
                    </AppScopeRightSidebarProvider>
                </PaneActionRailContext.Provider>
            </AppShellPluginUiProjectionValueProvider>,
        );
        try {
            // Waiting for the census held the slot for about a second on every cold Board, then closed it.
            expect(onVacantChange.mock.lastCall?.[0]).toBe(true);
        } finally { await screen.unmount(); }
    });

    it('keeps the shell destination owners idle while file state changes inside the active pane', async () => {
        let renders = 0;
        function NavigationProbe() {
            useOpenAppRightSidebarTab();
            useAppScopeRightSidebarDestinationHandler();
            renders += 1;
            return null;
        }
        const screen = await renderScreen(<NavigationProbe />);
        try {
            const initialRenders = renders;
            await act(async () => runtime.pane.openDetailsTab({
                key: 'file:notes.txt', kind: 'file', title: 'notes.txt',
                resource: { kind: 'file', path: 'notes.txt' },
            }));
            await act(async () => runtime.pane.patchDetailsTabState('file:notes.txt', { scrollTop: 120 }));
            expect(runtime.pane.scopeState?.details.activeTabKey).toBe('file:notes.txt');
            expect(renders - initialRenders).toBe(0);
        } finally { await screen.unmount(); }
    });

    it.each(['palette', 'plugin'] as const)('opens a populated standalone App panel from Discussion via %s', async (opener) => {
        const { router } = await import('expo-router');
        const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
        const { DiscussionPaneHost } = await import('@/components/discussions/DiscussionRightSidebar');
        const { buildDiscussionPaneScopeId } = await import('@/components/discussions/discussionPaneScope');
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
        const discussionId = 'discussion-a';
        const scopeId = buildDiscussionPaneScopeId({ discussionId });
        const destination = appDetailPlacement.binding.destination;
        const projection = projectionWith(withSelectedContributionOrigin(appDetailPlacement, {
            generation: 1, machineId: 'machine-a', materializationId: 'install-a',
        }));
        let binding: PluginSurfaceDestinationNavigationBinding | undefined;
        let pane: Pick<ReturnType<typeof useAppPaneContext>, 'dispatch' | 'getReadState'> | undefined;
        let openFromPalette: ReturnType<typeof useOpenAppRightSidebarTab> | undefined;
        const onBinding = (next: PluginSurfaceDestinationNavigationBinding) => { binding = next; };
        function Opener() {
            pane = useAppPaneContext(value => ({ dispatch: value.dispatch, getReadState: value.getReadState }));
            openFromPalette = useOpenAppRightSidebarTab();
            return null;
        }
        const screenFor = (appPanel: boolean) => <AppTargetNavigationScope projection={projection} onBinding={onBinding}>
            <Opener />
            {appPanel
                ? <AppScopeRightSidebar scopeId={APP_PANE_SCOPE_ID} pluginUiProjection={projection} platform="web" />
                : <DiscussionPaneHost discussionId={discussionId} main={null} />}
        </AppTargetNavigationScope>;
        routerState.pathname = '/discussions/discussion-a';
        const screen = await renderScreen(screenFor(false));
        try {
            expect(pane?.getReadState().activeScopeId).toBe(scopeId);
            await act(async () => pane?.dispatch({
                type: 'selectRightDestination', scopeId, destination: { kind: 'builtin', id: 'discussionParticipants' },
            }));
            const before = pane?.getReadState().scopes[scopeId].right;
            expect(before?.isOpen).toBe(true);
            const push = vi.mocked(router.push);
            push.mockClear();
            const input = { itemId: 'discussion-item' };
            await act(async () => {
                if (opener === 'palette') {
                    if (!openFromPalette) throw new Error('Expected the mounted palette opener');
                    openFromPalette(destination);
                } else {
                    if (!binding) throw new Error('Expected the mounted plugin opener');
                    await expect(binding.openSurface({ destination, input })).resolves.toEqual({ ok: true });
                }
            });
            expect(pane?.getReadState().scopes[scopeId].right).toEqual(before);
            expect(push).toHaveBeenCalledWith('/plugins/panels?pluginId=acme.preview&destinationId=detail-panel');
            routerState.pathname = '/plugins/panels';
            await screen.update(screenFor(true));
            expect(latestMountFor('detail-panel')?.placement.binding).toHaveProperty('destination', destination);
            expect(latestMountFor('detail-panel')?.launchInput).toEqual(opener === 'plugin' ? input : undefined);
        } finally {
            await screen.unmount();
        }
    });

    it('mounts an available app-scope plugin tab surface through the canonical host', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
        paneScopeSeed.selectedDestination = {
            kind: 'plugin',
            destination: appSidebarPlacement.binding.destination,
        };

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith(appSidebarPlacement)}
                projectionPhase="current"
                platform="web"
                testID="app-scope-right-sidebar"
            />,
        );

        expect(screen.findByTestId('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel')).toBeTruthy();
        expect(latestMountFor('app-panel')).toBeTruthy();
    });

    it('does not construct a fallback app-target navigation binding outside the shell host', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
        paneScopeSeed.selectedDestination = {
            kind: 'plugin',
            destination: appSidebarPlacement.binding.destination,
        };

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith(appSidebarPlacement)}
                projectionPhase="current"
                platform="web"
            />,
        );

        expect(latestMountFor('app-panel')).toBeTruthy();
        expect(latestMountFor('app-panel')?.binding?.openSurface).toBeUndefined();
    });

    it('applies each App deep link once, after its exact panel appears', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
        const nextPlacement = createAppSidebarPlacement({ descriptorId: 'next-panel', rendererId: 'detail-panel', order: 30 });
        const requested = appDetailPlacement.binding.destination;
        const render = (projection: PluginUiProjectionModel, destination = requested) => (
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                requestedDestination={destination}
                pluginUiProjection={projection}
                platform="web"
            />
        );

        const screen = await renderScreen(render(projectionWith(appSidebarPlacement)));
        expect(runtime.pane.scopeState?.right.selectedDestination ?? null).toBeNull();
        const projection = projectionWith(appSidebarPlacement, appDetailPlacement, nextPlacement);
        await screen.update(render(projection));
        expect(latestMountFor('detail-panel')).toBeTruthy();
        expect(latestMountFor('app-panel')).toBeNull();

        await screen.pressByTestIdAsync('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel');
        expect(runtime.pane.scopeState?.right.selectedDestination).toEqual({ kind: 'plugin', destination: appSidebarPlacement.binding.destination });
        expect(latestMountFor('app-panel')).toBeTruthy();

        await screen.update(render(projection, nextPlacement.binding.destination));
        expect(runtime.pane.scopeState?.right.selectedDestination).toEqual({ kind: 'plugin', destination: nextPlacement.binding.destination });
        expect(latestMountFor('next-panel')).toBeTruthy();
    });

    // §3.1: connectivity is no longer this sidebar's decision. The bound
    // controller keeps the already-admitted local destination selector alive
    // while daemon interaction is inactive; only daemon-backed methods retire.
    it('keeps the local destination selector available while the endpoint is offline', async () => {
        endpointConnectivityState.status = 'offline';
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
        const projection = projectionWith(appSidebarPlacement);
        paneScopeSeed.selectedDestination = {
            kind: 'plugin',
            destination: appSidebarPlacement.binding.destination,
        };

        await renderScreen(
            <AppTargetNavigationScope projection={projection}>
                <AppScopeRightSidebar
                    scopeId={APP_PANE_SCOPE_ID}
                    pluginUiProjection={projection}
                    projectionPhase="current"
                    platform="web"
                />
            </AppTargetNavigationScope>,
        );

        const offline = await createMountedHostApiClient('app-panel');
        expect(offline.api.version().methods).toContain('openSurface');

        endpointConnectivityState.status = 'online';
        const online = await createMountedHostApiClient('app-panel');
        expect(online.api.version().methods).toContain('openSurface');
    });

    it('renders the empty state when no app-scope plugin tabs are available', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith()}
                platform="web"
                testID="app-scope-right-sidebar-empty"
            />,
        );

        expect(screen.findByTestId('app-scope-right-sidebar-empty')).toBeTruthy();
        expect(latestMountFor('app-panel')).toBeNull();
    });

    it('never opens blank: with panels but none chosen, it offers to open one', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith(appSidebarPlacement)}
                projectionPhase="current"
                platform="web"
                closable
                testID="app-scope-right-sidebar"
            />,
        );

        expect(latestMountFor('app-panel')).toBeNull();
        expect(screen.findByTestId('app-scope-right-sidebar-none')).toBeTruthy();
        await act(async () => { screen.pressByTestId('app-scope-right-sidebar-none-open'); });
        expect(latestMountFor('app-panel')).toBeTruthy();
        await screen.unmount();
    });

    it('keeps a restored app plugin destination pending, then tombstones it when the settled catalog lacks it', async () => {
        paneScopeSeed.activeTabId = 'plugin:acme.preview:removed-panel';
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith()}
                projectionPhase="establishing"
                platform="web"
                testID="app-scope-right-sidebar-empty"
            />,
        );

        // A restored destination is user intent, so an empty establishing
        // catalog is pending rather than the sidebar's ordinary empty state.
        expect(screen.getTextContent()).toContain('common.loading');
        expect(screen.getTextContent()).not.toContain('pluginSurfaces.appScopeRightSidebar.empty');
        expect(screen.findByTestId('plugin-rn-ui-unavailable')).toBeNull();

        await screen.update(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith()}
                projectionPhase="current"
                platform="web"
                testID="app-scope-right-sidebar-empty"
            />,
        );

        expect(screen.findByTestId('plugin-rn-ui-unavailable')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('pluginSurfaces.appScopeRightSidebar.empty');
        expect(latestMountFor('app-panel')).toBeNull();
    });

    it('does not mount a fallback/unavailable plugin tab surface (fail-closed)', async () => {
        const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');

        const screen = await renderScreen(
            <AppScopeRightSidebar
                scopeId={APP_PANE_SCOPE_ID}
                pluginUiProjection={projectionWith({
                    ...appSidebarPlacement,
                    availability: { state: 'fallback', reason: 'feature_disabled', diagnostics: ['feature_disabled'] },
                })}
                platform="web"
                testID="app-scope-right-sidebar-deferred"
            />,
        );

        // The disabled-by-default tab is hidden, so the surface renders the empty state.
        expect(latestMountFor('app-panel')).toBeNull();
    });

    describe('openSurface launch input (EU-5a)', () => {
        async function renderTwoTabSidebar() {
            const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
            const projection = projectionWith(
                withSelectedContributionOrigin(appSidebarPlacement, {
                    generation: 1,
                    machineId: 'machine-a',
                    materializationId: 'install-a',
                }),
                withSelectedContributionOrigin(appDetailPlacement, {
                    generation: 1,
                    machineId: 'machine-a',
                    materializationId: 'install-a',
                }),
            );
            const screen = await renderScreen(
                <AppTargetNavigationScope projection={projection}>
                    <AppScopeRightSidebar
                        scopeId={APP_PANE_SCOPE_ID}
                        pluginUiProjection={projection}
                        platform="web"
                        testID="app-scope-right-sidebar-launch"
                    />
                </AppTargetNavigationScope>,
            );
            await act(async () => {
                screen.pressByTestId('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel');
            });
            return screen;
        }

        it('delivers author-supplied launch input to the destination render context', async () => {
            const screen = await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            expect(caller.api.version().methods).toContain('openSurface');

            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'item-7' });
            });

            expect(latestMountFor('detail-panel')).toBeTruthy();
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'item-7' });
        });

        it('reopens an already-selected destination with the new launch input', async () => {
            await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'first' });
            });
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'first' });

            // The destination is now the selected tab; reopening it must replace
            // the launch input rather than keep the first one.
            const reopener = await createMountedHostApiClient('detail-panel');
            await act(async () => {
                await reopener.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'second' });
            });
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'second' });
        });

        it('leaves launch input undefined when the author supplies none', async () => {
            await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' });
            });

            const destination = latestMountFor('detail-panel');
            expect(destination).toBeTruthy();
            if (!destination) throw new Error('Expected the admitted detail-panel mount');
            expect(destination.launchInput).toBeUndefined();
        });

        it('refuses a tab without an exact selected contribution origin instead of falling back to the union authority', async () => {
            const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
            const projection = projectionWith(
                withSelectedContributionOrigin(appSidebarPlacement, {
                    generation: 1,
                    machineId: 'machine-a',
                    materializationId: 'install-a',
                }),
                appDetailPlacement,
            );
            const screen = await renderScreen(
                <AppTargetNavigationScope projection={projection}>
                    <AppScopeRightSidebar
                        scopeId={APP_PANE_SCOPE_ID}
                        pluginUiProjection={projection}
                        platform="web"
                    />
                </AppTargetNavigationScope>,
            );
            await act(async () => {
                screen.pressByTestId('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel');
            });
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await expect(
                    caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'missing-origin' }),
                ).rejects.toMatchObject({
                    code: 'unavailable',
                    diagnostics: [{ code: 'plugin_surface_open_origin_unavailable', severity: 'error' }],
                });
            });

            expect(latestMountFor('detail-panel')).toBeNull();
            expect(latestMountFor('app-panel')).toBeTruthy();
        });

        it('rejects launch input above the bounded size with a typed error instead of truncating it', async () => {
            const { PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1 } = await import('@happier-dev/protocol/plugins/ui');
            await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            expect(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1).toBeGreaterThan(0);
            const oversize = { blob: 'x'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1) };
            await act(async () => {
                await expect(
                    caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, oversize),
                ).rejects.toMatchObject({
                    code: 'invalid_payload',
                    diagnostics: [{ code: 'plugin_surface_open_payload_invalid', severity: 'error' }],
                });
            });

            // Nothing is opened and nothing is truncated.
            expect(latestMountFor('detail-panel')).toBeNull();
        });

        it('retains launch input across a projection refresh from the same exact producer', async () => {
            const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
            const sidebarAtGeneration = (generation: number) => {
                const projection = {
                    ...projectionWith(
                        withSelectedContributionOrigin(appSidebarPlacement, {
                            generation,
                            machineId: 'machine-a',
                            materializationId: 'install-a',
                        }),
                        withSelectedContributionOrigin(appDetailPlacement, {
                            generation,
                            machineId: 'machine-a',
                            materializationId: 'install-a',
                        }),
                    ),
                    generation,
                };
                return (
                    <AppTargetNavigationScope projection={projection}>
                        <AppScopeRightSidebar
                            scopeId={APP_PANE_SCOPE_ID}
                            pluginUiProjection={projection}
                            platform="web"
                            testID="app-scope-right-sidebar-launch"
                        />
                    </AppTargetNavigationScope>
                );
            };
            const screen = await renderScreen(sidebarAtGeneration(4));
            await act(async () => {
                screen.pressByTestId('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel');
            });
            const caller = await createMountedHostApiClient('app-panel');
            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'item-7' });
            });
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'item-7' });

            await screen.update(sidebarAtGeneration(5));

            // Projection generation is freshness, not a new Account, occurrence, or materialization.
            expect(latestMountFor('detail-panel')).toBeTruthy();
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'item-7' });
        });

        it('does not deliver a same-machine input after the selected materialization changes', async () => {
            const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
            const sidebarAtMaterialization = (materializationId: string) => {
                const projection = projectionWith(
                    withSelectedContributionOrigin(appSidebarPlacement, {
                        generation: 4,
                        machineId: 'machine-a',
                        materializationId,
                    }),
                    withSelectedContributionOrigin(appDetailPlacement, {
                        generation: 4,
                        machineId: 'machine-a',
                        materializationId,
                    }),
                );
                return (
                    <AppTargetNavigationScope projection={projection}>
                        <AppScopeRightSidebar
                            scopeId={APP_PANE_SCOPE_ID}
                            pluginUiProjection={projection}
                            platform="web"
                        />
                    </AppTargetNavigationScope>
                );
            };
            const screen = await renderScreen(sidebarAtMaterialization('install-a'));
            await act(async () => {
                screen.pressByTestId('app-scope-right-sidebar-tab:plugin:acme.preview:app-panel');
            });
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'install-a' });
            });
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'install-a' });

            await screen.update(sidebarAtMaterialization('install-b'));

            // Generation and machine identity deliberately remain stable. The
            // target's selected materialization is a distinct producer, so it
            // cannot receive bounded input from the selected predecessor.
            expect(latestMountFor('detail-panel')?.launchInput).toBeUndefined();
        });

        it('retires tab launch input synchronously when the Account changes at the same server and machine', async () => {
            const accountA = captureActiveServerAccountScopeLifetime();
            expect(accountA?.isCurrent()).toBe(true);
            await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await caller.api.openSurface({ pluginId: 'acme.preview', localId: 'detail-panel' }, { itemId: 'account-a' });
            });
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'account-a' });

            const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            await act(async () => {
                const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-b' })).toString('base64url')}.signature` };
                const { serverUrl } = getActiveServerSnapshot();
                await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: runtime.serverId }, credentials);
                await restoreConnectionToActiveServer(credentials);
                // Transport restoration hydrates caches, not the authenticated profile scope.
                // Drive the canonical Account producer before checking lifetime retirement.
                storage.getState().activateProfileScope({ serverId: runtime.serverId, accountId: 'account-b' });
                accountLifetimeState.lifetime = captureActiveServerAccountScopeLifetime();
            });
            expect(accountA?.isCurrent()).toBe(false);
            expect(accountLifetimeState.lifetime?.scope.accountId).toBe('account-b');

            expect(latestMountFor('detail-panel')?.launchInput).toBeUndefined();
        });

        it('rejects an unresolvable destination with a typed error and keeps the current selection', async () => {
            await renderTwoTabSidebar();
            const caller = await createMountedHostApiClient('app-panel');

            await act(async () => {
                await expect(
                    caller.api.openSurface({ pluginId: 'acme.preview', localId: 'missing-panel' }),
                ).rejects.toMatchObject({
                    code: 'unavailable',
                    diagnostics: [{ code: 'plugin_surface_open_destination_unknown', severity: 'error' }],
                });
            });

            expect(latestMountFor('detail-panel')).toBeNull();
            expect(latestMountFor('app-panel')).toBeTruthy();
        });
    });

    // The whole point of an app-target container: the sidebar route is NOT
    // mounted yet. While the opener lived on the sidebar leaf, this exact first
    // open answered `plugin_surface_open_destination_owner_unavailable` because
    // the route that would have installed the resolver had never been entered.
    describe('app-lifetime rightSidebarTab navigation owner', () => {
        function coldProjection(): PluginUiProjectionModel {
            return projectionWith(
                withSelectedContributionOrigin(appSidebarPlacement, {
                    generation: 1,
                    machineId: 'machine-a',
                    materializationId: 'install-a',
                }),
                withSelectedContributionOrigin(appDetailPlacement, {
                    generation: 1,
                    machineId: 'machine-a',
                    materializationId: 'install-a',
                }),
            );
        }

        it('shares one delivered instance/input between an already-mounted rail and a later pane body', async () => {
            const sidebar = await import('./AppScopeRightSidebar');
            const Provider = sidebar.AppScopeRightSidebarProvider;
            const { RightSidebarActionRail } = await import('./RightSidebarActionRail');
            const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
            const reads: unknown[] = [];
            // Only the daemon RPC boundary is replaced; context admission and the Resource store stay real.
            const rpc = vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(async <R, A,>(request: ServerScopedMachineRpcParams<A>): Promise<R> => {
                let response: unknown;
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                    reads.push(request.payload);
                    response = { ok: true, resource: { pluginId: 'acme.preview', localId: 'issue-count' }, kind: 'config',
                        contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: Buffer.from('{"count":2}').toString('base64') };
                } else if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                    const payload = request.payload as Readonly<{ subscriptionId: string }>;
                    response = { ok: true, subscriptionId: payload.subscriptionId, digest: `sha256:${'a'.repeat(64)}` };
                } else if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT) {
                    return await new Promise<never>((_resolve, reject) => {
                        const abort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                        if (request.signal?.aborted) abort();
                        else request.signal?.addEventListener('abort', abort, { once: true });
                    });
                } else if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) response = { ok: true };
                else throw new Error(`Unexpected daemon RPC: ${request.method}`);
                return response as R; // Generic transport fixture; the real Resource RPC reader validates this response.
            });
            const original = withSelectedContributionOrigin(appDetailPlacement, { generation: 1, machineId: 'machine-a', materializationId: 'install-a' });
            const placement = { ...original, runtime: { resourceCapability: { readable: true, dynamic: true } },
                display: { title: 'Issues', defaultPlacement: 'auto' as const, countResourceId: 'issue-count' }, binding: normalizePluginUiDestinationBindingV1({
                pluginId: 'acme.preview', destinationId: 'detail-panel', rendererId: 'detail-panel', container: 'rightSidebarTab',
                target: { kind: 'app' },
            })! };
            const origin = executionOrigin({ machineId: 'machine-a', materializationId: 'install-a' });
            const physical: PluginUiProjectionModel = { ...projectionWith(placement), installedPackagesById: {
                'acme.preview': { ...widgetInstalledPackage('acme.preview', 'Issues'), occurrenceId: 'acme-preview-occurrence', executionOrigin: origin },
            }, resourcesById: { [buildQualifiedPluginContributionKey({ pluginId: 'acme.preview', localId: 'issue-count' })]: {
                id: 'issue-count', pluginId: 'acme.preview', resourceKind: 'config', contentType: 'application/json',
                scope: 'surface', occurrenceId: 'acme-preview-occurrence',
            } } };
            const projected = unionPluginUiProjections([{ machineId: 'machine-a', serverId: runtime.serverId,
                projection: physical, phase: 'current', interactionEnabled: true }], new Map([['acme.preview', origin]]));
            const projection = projected.pluginUiProjection;
            if (!projection) throw new Error('Expected the admitted plugin projection');
            let binding: PluginSurfaceDestinationNavigationBinding | null = null;
            const content = (body: boolean) => <AppShellPluginUiProjectionValueProvider value={{
                ...projected, pluginBrowserProjection: null, platform: 'web', accountLifetime: accountLifetimeState.lifetime,
                clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {},
            }}><AppTargetNavigationScope projection={projection} onBinding={next => { binding = next; }}>
                <Provider scopeId={APP_PANE_SCOPE_ID} pluginUiProjection={projection}>
                    <sidebar.AppScopeRightSidebarActionRail scopeId={APP_PANE_SCOPE_ID} />
                    {body ? <sidebar.AppScopeRightSidebar scopeId={APP_PANE_SCOPE_ID} pluginUiProjection={projection} /> : null}
                </Provider>
            </AppTargetNavigationScope></AppShellPluginUiProjectionValueProvider>;
            const screen = await renderScreen(content(false));
            try {
                await act(async () => { await binding!.openSurface({ destination: { pluginId: 'acme.preview', localId: 'detail-panel' },
                    input: { filter: 'open' } }); });
                const expectedContext = resolvePluginSidebarResourceContext({ binding: placement.binding, launchInput: { filter: 'open' } });
                await vi.waitFor(() => expect(reads).toContainEqual(expect.objectContaining({ context: expectedContext })));
                await vi.waitFor(() => expect(screen.findByTestId('app-scope-right-sidebar-rail:plugin:acme.preview:detail-panel:badge')).toBeTruthy());
                const readCount = () => screen.tree.findByType(RightSidebarActionRail).props.actions.find((action: RightSidebarRailAction) => action.pluginCount)?.pluginCount;
                expect(readCount()).toMatchObject({ launchInput: { filter: 'open' } });
                expect(readCount()?.mountInstanceKey).toBeUndefined();
                expect(latestMountFor('detail-panel')).toBeNull();
                await screen.update(content(true));
                expect(latestMountFor('detail-panel')).toMatchObject({ launchInput: { filter: 'open' } });
                expect(latestMountFor('detail-panel')?.mountInstanceKey).toBeUndefined();
                expect(readCount()?.launchInput).toEqual(latestMountFor('detail-panel')?.launchInput);
            } finally { await screen.unmount(); rpc.mockRestore(); }
        });

        it('opens an app right-sidebar destination before that route has ever mounted, then stays idempotent', async () => {
            const { AppScopeRightSidebar } = await import('./AppScopeRightSidebar');
            const { router } = await import('expo-router');
            const projection = coldProjection();
            let binding: PluginSurfaceDestinationNavigationBinding | null = null;

            // Cold app: the shell boundary is up, no sidebar route is mounted.
            const screen = await renderScreen(
                <AppTargetNavigationScope
                    projection={projection}
                    onBinding={(next) => { binding = next; }}
                />,
            );
            expect(binding).not.toBeNull();
            expect(latestMountFor('detail-panel')).toBeNull();

            await act(async () => {
                await expect(binding!.openSurface({
                    destination: { pluginId: 'acme.preview', localId: 'detail-panel' },
                    input: { itemId: 'cold-open' },
                })).resolves.toEqual({ ok: true });
            });

            expect(router.push).toHaveBeenCalledWith('/plugins/panels?pluginId=acme.preview&destinationId=detail-panel');
            expect(runtime.pane.scopeState?.right).toMatchObject({
                selectedDestination: {
                    kind: 'plugin',
                    destination: { pluginId: 'acme.preview', localId: 'detail-panel' },
                },
            });

            // The route now mounts and renders the destination the open selected,
            // together with the launch input that rode across the navigation.
            routerState.pathname = '/plugins/panels';
            await act(async () => {
                await screen.update(
                    <AppTargetNavigationScope
                        projection={projection}
                        onBinding={(next) => { binding = next; }}
                    >
                        <AppScopeRightSidebar
                            scopeId={APP_PANE_SCOPE_ID}
                            pluginUiProjection={projection}
                            platform="web"
                            testID="app-scope-right-sidebar-cold"
                        />
                    </AppTargetNavigationScope>,
                );
            });

            expect(latestMountFor('detail-panel')).toBeTruthy();
            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'cold-open' });

            // A second open of the same destination remains a single owner and a
            // single truthful success; it must not double-register or re-navigate.
            const pushCallsBeforeReopen = (router.push as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
            await act(async () => {
                await expect(binding!.openSurface({
                    destination: { pluginId: 'acme.preview', localId: 'detail-panel' },
                    input: { itemId: 'reopened' },
                })).resolves.toEqual({ ok: true });
            });

            expect(latestMountFor('detail-panel')?.launchInput).toEqual({ itemId: 'reopened' });
            expect((router.push as unknown as { mock: { calls: unknown[] } }).mock.calls.length)
                .toBe(pushCallsBeforeReopen);
        });
    });
});
