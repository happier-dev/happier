import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DaemonContributionRegistryProjectionDescribeResponseSchema,
    PluginProjectionV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';
import { createSessionPaneScopeId } from './sessionPaneScopeId';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

// Only the native SDK/router and actual Home HTTP/Socket transport are
// substituted. Session lookup, projection, pane reducer and launch owners run real.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const dimensions = () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 });
    return createReactNativeWebMock({ useWindowDimensions: dimensions, Dimensions: { get: dimensions } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('react-native-safe-area-context', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-safe-area-context')>(),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    initialWindowMetrics: null,
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const sessionId = 'standalone-session-sidebar';
const pluginId = 'acme.standalone-sidebar';
const destination = { pluginId, localId: 'notes' };
const destinationBinding = normalizePluginUiDestinationBindingV1({
    pluginId, destinationId: destination.localId, rendererId: 'notes-renderer',
    container: 'rightSidebarTab', target: { kind: 'session' },
});
if (!destinationBinding) throw new Error('Canonical destination schema refused the Session sidebar fixture');
const runtime = installSessionPaneRuntimeTestHarness({
    sessionId,
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    scopeId: ({ serverId }) => createSessionPaneScopeId(sessionId, serverId),
    rpc: async method => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1,
                projection: createProjection(destinationBinding, destination.localId),
            });
        }
        throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
    },
});

// Install the actual transport before loading the real sidebar graph.
const { SessionRightPanel } = await import('./SessionRightPanel');
const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
const { createPluginSurfaceDestinationNavigationBinding, PluginSurfaceDestinationNavigationBindingProvider,
    PluginSurfacePaneLaunchScope, useRegisterPluginSurfaceDestinationNavigationOwner } =
    await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
const { useAppScopeRightSidebarDestinationHandler } = await import('@/components/appShell/rightSidebar/appScopeRightSidebarNavigation');
const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
const { normalizePluginUiProjection, isPluginUiDestinationSurfacePlacementProjection } = await import('@/sync/domains/plugins/ui/projection');
const { readPluginUiProjectionEntryExecutionOrigin, unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');

function createProjection(binding: NonNullable<typeof destinationBinding>, descriptorId: string) {
    return PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
        pluginUi: { family: 'pluginUi', entriesById: { [descriptorId]: {
            id: descriptorId, pluginId, occurrenceId: 'notes-install', contributionKind: 'surfacePlacement',
            descriptorId, binding, target: binding.target,
            renderer: { kind: 'declarative', contributionId: 'notes-renderer' },
            display: { developerFallback: 'Notes' },
            availability: { state: 'available', reason: 'available', diagnostics: [] },
            executionOrigin: { serverIdentityId: runtime.serverIdentityId,
                materializationRef: { pluginId, machineId: 'm1', materializationId: 'notes-install' } },
            headerActions: [],
        } } },
    } });
}

function AppSidebarOwner(props: Readonly<{ binding: ReturnType<typeof createPluginSurfaceDestinationNavigationBinding> }>) {
    const handler = useAppScopeRightSidebarDestinationHandler();
    const owner = React.useMemo(() => ({ container: 'rightSidebarTab' as const, handler }), [handler]);
    useRegisterPluginSurfaceDestinationNavigationOwner(owner, props.binding);
    return null;
}

beforeEach(async () => {
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    clearDaemonMergedProjectionCacheForTests();
    // The sidebar page comes from the Session's computer, which has just been seen.
    await publishMachineInventoryForTest(runtime.accountScope!, [
        createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a', machine: { activeAt: Date.now() } }),
    ]);
    const session = createSessionFixture({ id: sessionId, serverId: runtime.serverId });
    storage.getState().applySessions([{ ...session, metadata: { path: '/worktree', host: 'localhost', ...session.metadata, machineId: 'm1' } }]);
});

describe('SessionRightPanel standalone navigation authority', () => {
    it('opens its exact Session destination through the real sidebar owner when nested under an app navigation binding', async () => {
        const screen = await renderScreen(<runtime.Wrapper />);
        try {
            const scopeId = createSessionPaneScopeId(sessionId, runtime.serverId);
            const lifetime = captureActiveServerAccountScopeLifetime();
            expect(lifetime?.isCurrent()).toBe(true);
            // This is the same target/no-scoped-facts binding shape supplied by AppShell.
            const appBinding = createPluginSurfaceDestinationNavigationBinding({
                targetKind: 'app', placements: [], accountLifetime: lifetime,
            });
            await act(async () => runtime.pane.selectRightDestination({ kind: 'plugin', destination }));
            await screen.update(<runtime.Wrapper>
                <PluginSurfaceDestinationNavigationBindingProvider binding={appBinding}>
                    <SessionRightPanel sessionId={sessionId} scopeId={scopeId} presentation="screen" />
                </PluginSurfaceDestinationNavigationBindingProvider>
            </runtime.Wrapper>);
            await vi.waitFor(() => expect(screen.findByType(PluginSurfacePlacementHost)?.props.binding?.openSurface).toBeTypeOf('function'));
            const host = screen.findByType(PluginSurfacePlacementHost);
            expect(host.props).toMatchObject({ sessionId, serverId: runtime.serverId, machineId: 'm1' });
            const input = { addressedTo: 'exact-session-sidebar' };
            await act(async () => {
                expect(await host.props.binding.openSurface({ destination, input })).toEqual({ ok: true });
            });
            expect(runtime.pane.scopeState?.right.selectedDestination).toEqual({ kind: 'plugin', destination });
            expect(screen.findByType(PluginSurfacePlacementHost).props.launchInput).toEqual(input);
        } finally {
            await screen.unmount();
        }
    });

    it('delivers successive App launches beside a Session and clears them on manual return', async () => {
        const screen = await renderScreen(<runtime.Wrapper />);
        try {
            const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
            const { useRegisterSessionPaneDriver } = await import('./useRegisterSessionPaneDriver');
            const scopeId = createSessionPaneScopeId(sessionId, runtime.serverId);
            let dispatch: ReturnType<typeof useAppPaneContext>['dispatch'] | undefined;
            function PaneStateObserver() {
                useRegisterSessionPaneDriver(sessionId, runtime.serverId);
                dispatch = useAppPaneContext(value => value.dispatch);
                return null;
            }
            const lifetime = captureActiveServerAccountScopeLifetime();
            expect(lifetime?.isCurrent()).toBe(true);
            const appDestination = { pluginId, localId: 'app-notes' };
            const appDestinationBinding = normalizePluginUiDestinationBindingV1({
                pluginId, destinationId: appDestination.localId, rendererId: 'notes-renderer',
                container: 'rightSidebarTab', target: { kind: 'app' },
            });
            if (!appDestinationBinding) throw new Error('Canonical destination schema refused the app neighbor');
            const appProjection = normalizePluginUiProjection(createProjection(appDestinationBinding, appDestination.localId));
            const producer = Object.values(appProjection.surfacePlacementsById)[0];
            const origin = readPluginUiProjectionEntryExecutionOrigin(producer);
            if (!origin) throw new Error('The app neighbor has no producer-stamped execution origin');
            const union = unionPluginUiProjections([{
                machineId: 'm1', serverId: runtime.serverId, projection: appProjection,
                phase: 'current', interactionEnabled: true,
            }], new Map([[pluginId, origin]]));
            const placements = Object.values(union.pluginUiProjection?.surfacePlacementsById ?? {})
                .filter(isPluginUiDestinationSurfacePlacementProjection);
            expect(placements).toHaveLength(1);
            const appBinding = createPluginSurfaceDestinationNavigationBinding({
                targetKind: 'app', placements, accountLifetime: lifetime,
            });
            await act(async () => runtime.pane.selectRightDestination({ kind: 'plugin', destination }));
            await screen.update(<runtime.Wrapper>
                <PaneStateObserver />
                <AppShellPluginUiProjectionValueProvider value={{ ...union, pluginBrowserProjection: null,
                    machineId: 'm1', serverId: runtime.serverId, accountLifetime: lifetime, phase: 'current',
                    interactionEnabled: true, platform: 'web', clientExecutableActivation: { status: 'ready' },
                    reloadConnectedAccountProjection() {}, reloadClientExecutables() {} }}>
                    <PluginSurfacePaneLaunchScope accountLifetime={lifetime}>
                        <PluginSurfaceDestinationNavigationBindingProvider binding={appBinding}>
                            <AppSidebarOwner binding={appBinding} />
                            <PluginSurfacePaneLaunchScope accountLifetime={lifetime}>
                                <SessionRightPanel sessionId={sessionId} scopeId={scopeId} presentation="screen" />
                            </PluginSurfacePaneLaunchScope>
                        </PluginSurfaceDestinationNavigationBindingProvider>
                    </PluginSurfacePaneLaunchScope>
                </AppShellPluginUiProjectionValueProvider>
            </runtime.Wrapper>);
            await vi.waitFor(() => expect(screen.findByType(PluginSurfacePlacementHost)?.props.binding?.openSurface).toBeTypeOf('function'));
            await act(async () => dispatch?.({ type: 'activateScope', scopeId }));
            const caller = screen.findByType(PluginSurfacePlacementHost).props.binding;
            const appHost = () => screen.tree.findAllByType(PluginSurfacePlacementHost)
                .find(host => host.props.placement.binding.targetKind === 'app');
            for (const itemId of ['first', 'second']) {
                await act(async () => {
                    await expect(caller.openSurface({ destination: appDestination, input: { itemId } })).resolves.toEqual({ ok: true });
                });
                expect(appHost()?.props).toMatchObject({ launchInput: { itemId } });
            }
            await screen.pressByTestIdAsync(`session-rightpanel-tab:plugin:${pluginId}:${destination.localId}`);
            await screen.pressByTestIdAsync(`session-rightpanel-tab:plugin:${pluginId}:${appDestination.localId}`);
            expect(appHost()?.props.placement.binding.destination).toEqual(appDestination);
            expect(appHost()?.props.launchInput).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });
});
