import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { PluginAccountAvailabilityIntentReadResponseV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createDeferred, createMachineFixture, createMachineMetadataFixture, renderScreen } from '@/dev/testkit';
import { createScmCapabilities, ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { projectLastActiveRootPathState, projectLastActiveWorktreeIdState } from '@/sync/domains/state/navigationUiState';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { resolveProjectSelectionPreferenceKeys } from '@/sync/domains/settings/projectSelectionPersistence';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';

const viewport = vi.hoisted(() => ({ width: 1440 }));
installSessionDetailsPanelNonRnModuleMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
}));
type RpcRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0];
const daemon = vi.hoisted(() => vi.fn<(request: RpcRequest) => Promise<unknown>>(
    async () => ({ success: false, errorCode: 'FEATURE_UNSUPPORTED' })));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemon));

const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const runtime = installSessionPaneRuntimeTestHarness({ features: () => createRootLayoutFeaturesResponse({
    features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } },
}) });
const { storage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { router: navigation } = await import('expo-router');
const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const { getInstalledPluginReactNativeModuleRegistry } = await import('@/components/plugins/reactNative/moduleRegistry');
const { createInstalledPluginUiReactNativeRuntimeProjectionSource } = await import('@/components/plugins/reactNative/projectionInvalidation');
const { ProjectDestinationBody } = await import('./ProjectDestinationBody');
const { SourceControlUnavailableState } = await import('@/components/workspaces/scm/states/SourceControlUnavailableState');
const { PluginSurfaceFallback } = await import('@/components/sessions/panes/PluginSurfaceFallback');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { MobileBottomChromeHost } = await import('@/components/navigation/mobile/chrome/MobileBottomChromeHost');
const { ProjectCockpitTabBar } = await import('@/components/navigation/mobile/chrome/bars/ProjectCockpitTabBar');
const { DetailPhoneMoreMenu } = await import('@/components/navigation/mobile/chrome/bars/detailPhoneNavigation');
const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { ProjectShellHeaderHost } = await import('@/components/projects/shell/ProjectShellHeaderHost');
const { ProjectOverviewWidgets } = await import('./ProjectOverviewWidgets');
const { ProjectPagePaneScopeHost } = await import('./PluginProjectPageBody');
const { ProjectOpenResolutionPage } = await import('@/components/projects/ProjectOpenResolution');
const { ProjectCockpitShell } = await import('@/components/workspaceCockpit/project/ProjectCockpitShell');
const { PaneTabDestination } = await import('@/components/appShell/panes/PaneTabDestination');
const { selectedPaneDestinationTabKey } = await import('@/components/appShell/panes/model/selectedPaneDestination');
const { WorkspaceDetailsPanel } = await import('@/components/projects/panes/WorkspaceDetailsPanel');
const { DetailsSurfaceFallback } = await import('@/components/appShell/panes/details/surfaces/DetailsSurfaceFallback');
const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');

beforeEach(() => {
    daemon.mockClear();
    replacePersistentUiStateForTest(projectLastActiveRootPathState, {});
    replacePersistentUiStateForTest(projectLastActiveWorktreeIdState, {});
});

it('keeps the addressed checkout in the Project header, Overview, and both detached pane entries', async () => {
    viewport.width = 1440;
    const home = createHomeGovernanceHarness();
    const host = 'other-project-home.test';
    const removeOverlay = pushRuntimeFetchOverlay(next => (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return url.hostname === host ? home.request(input, init) : next(input, init);
    });
    onTestFinished(async () => { removeOverlay(); await home.reset(); });
    const serverId = resolveServerProfileScopeIdForIdentifier(await home.addHome({ name: 'Other Project Home',
        serverUrl: `https://${host}`, serverIdentityId: 'srv_other_project_home', accountId: 'other-account' }));
    const checkout = { id: 'same-checkout-id', serverId, machineId: 'other-machine', rootPath: '/other/project', createdAtMs: 1 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ ...checkout, serverId: runtime.serverId,
        machineId: 'current-machine', rootPath: '/current/project' }] });
    home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }),
    });

    const wrap = (child: React.ReactNode) => <runtime.Wrapper>
        <MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>{child}</SessionCockpitChromeRegistryProvider></MainAppTabStateProvider>
    </runtime.Wrapper>;
    const pathname = `/projects/${checkout.id}`;
    const screen = await renderScreen(wrap(<DestinationInstanceHost tabId="addressed-project" ref={{ kind: 'project',
        params: { workspaceRefId: checkout.id, serverId } }} pathname={pathname} visible focused navigation={navigation}>
        <ProjectDestinationBody />
    </DestinationInstanceHost>));
    await vi.waitFor(() => expect(screen.findAllByType(ProjectShellHeaderHost).length
        + screen.findAllByType(ProjectOpenResolutionPage).filter(page => page.props.resolution?.kind === 'resolved').length)
        .toBeGreaterThan(0));
    expect(screen.findAllByType(ProjectShellHeaderHost).map(header => header.props.workspaceRef)).toEqual([
        expect.objectContaining(checkout),
    ]);
    expect(screen.findByType(ProjectOverviewWidgets).props.workspaceRef).toMatchObject(checkout);
    const scopeId = screen.findByType(ProjectCockpitShell).props.scopeId;
    const menuActions: readonly PageHeaderMenuAction[] | undefined = screen.findByType(ProjectShellHeaderHost).props.menuActions;
    const availableOn = menuActions?.find(action => action.id === 'availableOn');
    expect(availableOn).toBeDefined();
    await act(async () => { availableOn?.onSelect(); });
    // Every result of this Project is one press away, whether or not Overview shows a widget that lists some.
    const push = vi.spyOn(navigation, 'push').mockImplementation(() => {});
    await act(async () => { menuActions?.find(action => action.id === 'allResults')?.onSelect(); });
    expect(push.mock.calls.map(([href]) => href)).toEqual([allResultsRoute({ workspaceRefId: checkout.id, serverId })]);
    push.mockRestore();
    const address = { kind: 'paneTab' as const, serverId, accountId: 'other-account', layoutId: 'layout', scopeId };
    // The Project shows another checkout; its Changes and Stash keep it in their own window.
    const { persistProjectSelectionUiState } = await import('@/sync/domains/state/projectSelectionUiState');
    const { resolveProjectSelectionPreferenceKeys } = await import('@/sync/domains/settings/projectSelectionPersistence');
    persistProjectSelectionUiState(resolveProjectSelectionPreferenceKeys([checkout], checkout), '/other/project-feature', 'feature');
    await screen.update(wrap(<PaneTabDestination address={{ ...address, tabKey: 'workspaceInfo' }} detached />));
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceDetailsPanel).length
        + screen.findAllByType(DetailsSurfaceFallback).length).toBeGreaterThan(0));
    expect(screen.findAllByType(WorkspaceDetailsPanel).map(panel => panel.props.workspaceRef)).toEqual([
        expect.objectContaining(checkout),
    ]);
    expect(screen.findByType(WorkspaceDetailsPanel).props)
        .toMatchObject({ activeRootPath: '/other/project-feature', activeWorktreeId: 'feature' });
    const selectedTabKey = selectedPaneDestinationTabKey('right');
    await screen.update(wrap(<PaneTabDestination address={{ ...address, tabKey: selectedTabKey }} detached />));
    await vi.waitFor(() => expect(screen.findByType(ProjectPagePaneScopeHost).props.surfaceScope).toMatchObject({
        serverId, machineId: checkout.machineId, projectId: checkout.id,
    }));
    expect(storage.getState().profileScope?.serverId).toBe(runtime.serverId);
    await screen.unmount();
});

it('preserves companion navigation from a sibling checkout widget on the addressed Home', async () => {
    viewport.width = 1440;
    const { ProjectPageCatalogProvider } = await import('../navigation/useProjectPageCatalog');
    const { ProjectBuiltinWidgetBody } = await import('../widgets/ProjectBuiltinWidgetBody');
    const { ProjectScriptsBody } = await import('../projectSetup/ProjectScriptsBody');
    const home = createHomeGovernanceHarness();
    onTestFinished(() => home.reset());
    const serverId = resolveServerProfileScopeIdForIdentifier(await home.addHome({
        name: 'Widget Home', serverUrl: 'https://widget-project-home.test', accountId: 'widget-account',
    }));
    const routeCheckout = { id: 'route-checkout', serverId, projectKey: 'widget-project', machineId: 'route-machine',
        rootPath: '/project', createdAtMs: 1 };
    const widgetCheckout = { ...routeCheckout, id: 'widget-checkout', machineId: 'widget-machine', rootPath: '/widget' };
    const push = vi.fn();
    const render = (checkout: typeof widgetCheckout) => <runtime.Wrapper>
        <MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
            <DestinationInstanceHost tabId="widget-project" ref={{ kind: 'project', params: {
                workspaceRefId: routeCheckout.id, serverId, right: 'git',
            } }} pathname={`/projects/${routeCheckout.id}`} visible focused navigation={{ ...navigation, push }}>
                <ProjectPageCatalogProvider workspaceRef={routeCheckout} activeRootPath={routeCheckout.rootPath}>
                    <ProjectBuiltinWidgetBody id="project_scripts" checkout={checkout}
                        workspace={workspaceAddressFromRefV2(checkout)} testID="sibling-scripts" />
                </ProjectPageCatalogProvider>
            </DestinationInstanceHost>
        </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider>
    </runtime.Wrapper>;
    const screen = await renderScreen(render(widgetCheckout));
    await act(async () => { screen.findByType(ProjectScriptsBody).props.onOpenScripts(); });
    expect(push).toHaveBeenCalledOnce();
    const location = new URL(String(push.mock.calls[0]?.[0]), 'https://app.test');
    expect(location.pathname).toBe('/projects/widget-checkout/scripts');
    expect(location.searchParams.get('serverId')).toBe(serverId);
    expect(location.searchParams.get('right')).toBe('git');

    push.mockClear();
    await screen.update(render({ ...widgetCheckout, serverId: runtime.serverId }));
    await act(async () => { screen.findByType(ProjectScriptsBody).props.onOpenScripts(); });
    expect(push).toHaveBeenCalledOnce();
    const otherHomeLocation = new URL(String(push.mock.calls[0]?.[0]), 'https://app.test');
    expect(otherHomeLocation.searchParams.get('serverId')).toBe(runtime.serverId);
    expect(otherHomeLocation.searchParams.has('right')).toBe(false);
    await screen.unmount();
});

describe('external Project page through the real destination host', () => {
    it.each([
        { width: 1440, worktree: 'base' },
        { width: 390, worktree: 'base' },
        { width: 1440, worktree: 'feature' },
        { width: 1440, worktree: 'missing' },
        { width: 1440, worktree: 'offline' },
    ] as const)('settles the $worktree checkout at width $width', async ({ width, worktree }) => {
        viewport.width = width;
        const pluginId = 'fixture.project-pages';
        const ids = ['builds', 'notes'] as const;
        const workspaceRef = { id: `wr_external_${worktree}`, serverId: runtime.serverId, machineId: `checkout-${worktree}`,
            rootPath: '/offline/repo', projectKey: 'logical-project', createdAtMs: 1 };
        const requiresDiscovery = worktree !== 'base';
        const machineOffline = worktree === 'offline';
        const featurePath = '/checkouts/feature';
        const featureRef = { ...workspaceRef, id: `${workspaceRef.id}_feature`, rootPath: featurePath };
        const workspaceRefs = worktree === 'feature' ? [workspaceRef, featureRef] : [workspaceRef];
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const expectedRootPath = worktree === 'feature' ? featurePath : workspaceRef.rootPath;
        const expectedWorktreeId = worktree === 'feature' ? 'gitwt_feature' : '@root';
        const reply = createDeferred<unknown>();
        const defaultRpc = daemon.getMockImplementation()!;
        onTestFinished(() => { daemon.mockImplementation(defaultRpc); });
        if (requiresDiscovery) {
            daemon.mockImplementation(request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT
                ? reply.promise : defaultRpc(request));
        }
        storage.getState().applyMachines(requiresDiscovery
            ? [
                createMachineFixture({ id: workspaceRef.machineId, active: !machineOffline, activeAt: machineOffline ? 1 : Date.now(),
                    metadata: createMachineMetadataFixture({ displayName: 'North laptop' }) }),
                createMachineFixture({ id: 'sibling-machine', metadata: createMachineMetadataFixture({ displayName: 'Blue workstation' }) }),
            ] : [],
            true, { sourceServerId: runtime.serverId });
        // This journey opens only the page. Tablet's optional, initially open Git
        // companion has its own checkout workload and is not part of page discovery.
        storage.setState({ settings: { ...storage.getState().settings, mobileWorkspaceExperienceV1: 'cockpit' },
            localSettings: { ...storage.getState().localSettings, uiMultiPanePanelsEnabled: false } });
        const artifactGraphs = ids.map((localId, index) => {
            const artifactId = `project-${localId}`;
            const entry = `react-native/${artifactId}/entry.cjs.bundle`;
            return PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry,
                files: [{ relativePath: entry, digest: `sha256:${'b'.repeat(64)}`, byteSize: 16 }],
                digest: `sha256:${(index === 0 ? 'a' : 'c').repeat(64)}`, builtWith: { bundler: 'esbuild', version: '0.27.2' },
                executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
        });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('The real Home fixture must admit an Account');
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
            hostingCapability: { enabled: false }, intent: { pluginId, desiredVersion: '1.0.0', enabled: true,
                offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
            release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'d'.repeat(64)}`,
                normalizedManifest: PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId,
                    version: '1.0.0', displayName: 'Project tools', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                    contributes: { ui: { renderers: ids.map((id, index) => ({ id: `${id}-renderer`, kind: 'reactNative', artifact: artifactGraphs[index]!.artifactId,
                            requiredHostMethods: ['context'] })),
                        views: ids.map(id => ({ id, container: 'appPage', target: { kind: 'project' }, renderer: `${id}-renderer`,
                            title: id, instancePolicy: 'singleton' })) } } }),
                collectionContracts: [], uiSlots: ids.map((id, index) => ({ contributionId: `${id}-renderer`,
                    artifactId: artifactGraphs[index]!.artifactId, tier: 'reactNative', platform: 'web',
                    artifactDigest: artifactGraphs[index]!.digest, hostUiApiRange: '^1.0.0', artifactGraph: artifactGraphs[index] })),
                packageAssetArchive: { archiveDigestSha256: `sha256:${'e'.repeat(64)}`, resources: [] } },
            packageAssets: [], uiArtifacts: [] });
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: { availabilityCursor: 1,
            intentReads: [{ pluginId, response }], materializations: [], snapshots: [], inventoryComplete: true } });
        const accountReader = readPluginAccountAvailability(accountLifetime.scope);
        expect(accountReader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
        const model = accountReader.readAccountUiProjection();
        if (!model) throw new Error('The Account Availability producer must publish the external Project pages');
        expect(Object.values(model.surfacePlacementsById).map(page => page.binding.kind === 'destination'
            ? page.binding.destination.localId : null)).toEqual([...ids]);
        expect(Object.values(model.surfacePlacementsById).every(page => page.hostAccountOrigin !== undefined)).toBe(true);
        const cacheKeys = ids.map(id => {
            const entry = Object.values(model.reactNativeBundlesById).find(bundle => bundle.contributionId === `${id}-renderer`);
            const facts = entry?.runtime;
            if (!facts || typeof facts !== 'object' || !('cacheKey' in facts) || typeof facts.cacheKey !== 'string') {
                throw new Error(`The Account renderer ${id} must have an admitted module cache key`);
            }
            return facts.cacheKey;
        });
        const contexts: RenderContext[] = [];
        let siblingRenders = 0;
        // The standalone projection value provider does not own runtime activation.
        // Borrow the same Account projection source the real AppShell uses so a
        // checkout companion cannot retire this current Account's admitted modules.
        const artifactSource = createInstalledPluginUiReactNativeRuntimeProjectionSource();
        onTestFinished(() => artifactSource.dispose());
        artifactSource.update({ projection: model, accountLifetime, isCurrent: () => accountLifetime.isCurrent() });
        const registry = getInstalledPluginReactNativeModuleRegistry();
        // Foreign plugin execution is supplied at the installed-module boundary. The real
        // registry, native renderer, surface mount, catalog, route and stores stay in the path.
        for (const [index, localId] of ids.entries()) {
            const cacheKey = cacheKeys[index]!;
            const fence = registry.captureWriteFence(cacheKey);
            if (!fence) throw new Error('fixture module must have active admission');
            registry.write(cacheKey, { renderSurface: context => {
                if (localId === 'notes') siblingRenders += 1;
                else contexts.push(context);
                return <View testID={`external-project-${localId}`} />;
            } }, fence);
        }
        const projection = { pluginUiProjection: model, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: null, serverId: runtime.serverId, platform: 'web' as const,
            accountLifetime, clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
        const render = (subPath: string, visible: boolean, focused = visible, projectRoot = false) => <runtime.Wrapper>
            <MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
            <AppShellPluginUiProjectionValueProvider value={projection}>
                <DestinationInstanceHost tabId="external-project" ref={{ kind: 'project', params: {
                    workspaceRefId: workspaceRef.id, serverId: runtime.serverId,
                    ...(requiresDiscovery ? { worktreeId: `gitwt_${machineOffline ? 'feature' : worktree}` } : {}),
                    ...(projectRoot ? {} : { pageId: `plugins/${pluginId}/builds${subPath ? `/${subPath}` : ''}` }),
                } }} pathname={projectRoot ? `/projects/${workspaceRef.id}`
                    : `/projects/${workspaceRef.id}/plugins/${pluginId}/builds${subPath ? `/${subPath}` : ''}`}
                    visible={visible} focused={focused} navigation={navigation}>
                    <ProjectDestinationBody />
                    {width === 390 ? <MobileBottomChromeHost /> : null}
                </DestinationInstanceHost>
            </AppShellPluginUiProjectionValueProvider>
            </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider>
        </runtime.Wrapper>;
        const settingsWrite = vi.spyOn(storage.getState(), 'applyLocalSettings');
        onTestFinished(() => settingsWrite.mockRestore());
        const screen = await renderScreen(render('', false));
        if (!requiresDiscovery) expect(daemon.mock.calls).toHaveLength(0);
        expect(contexts).toHaveLength(0);
        expect(siblingRenders).toBe(0);
        const preferenceKeys = resolveProjectSelectionPreferenceKeys(workspaceRefs, workspaceRef)!;
        expect(projectLastActiveRootPathState.read(preferenceKeys.storageKey)).toBeUndefined();
        await screen.update(render('runs/42', true));
        if (requiresDiscovery) {
            expect(contexts).toHaveLength(0);
            expect(projectLastActiveRootPathState.read(preferenceKeys.storageKey)).toBeUndefined();
            expect(projectLastActiveWorktreeIdState.read(preferenceKeys.storageKey)).toBeUndefined();
            if (machineOffline) {
                await vi.waitFor(() => expect(screen.findByType(SourceControlUnavailableState).props).toMatchObject({
                    errorCode: 'machine_offline',
                    workspaceScope: { machineId: workspaceRef.machineId, rootPath: workspaceRef.rootPath },
                }));
                expect(daemon.mock.calls.some(([request]) => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toBe(false);
                await screen.unmount();
                return;
            }
            await vi.waitFor(() => expect(daemon.mock.calls.some(([request]) => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toBe(true));
            await act(async () => reply.resolve({ success: true, snapshot: ScmWorkingSnapshotSchema.parse({
                projectKey: workspaceRef.projectKey, fetchedAt: Date.now(),
                repo: { isRepo: true, rootPath: workspaceRef.rootPath, backendId: 'git', mode: '.git',
                    worktrees: [{ id: 'gitwt_feature', path: featurePath, branch: 'feature', isCurrent: false }] },
                capabilities: createScmCapabilities({ readStatus: true }),
                branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                hasConflicts: false, entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
                    includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                detail: 'summary',
            }) }));
        }
        await vi.waitFor(() => expect(screen.findHostByTestId('external-project-builds'), JSON.stringify(
            screen.findAllByType(PluginSurfaceFallback).map(node => ({ testID: node.props.testID, reasonCode: node.props.reasonCode })),
        )).not.toBeNull());
        expect(screen.findHostByTestId('plugin-page-execution.chip')).toBeNull();
        expect(screen.findHostByTestId('plugin-page-execution.current')).toBeNull();
        expect(contexts.at(-1)?.surface.target).toMatchObject({ kind: 'project', projectKey: workspaceRef.projectKey,
            checkout: { id: worktree === 'feature' ? featureRef.id : workspaceRef.id, serverId: runtime.serverId, machineId: workspaceRef.machineId } });
        expect(contexts.at(-1)?.surface.target).toMatchObject(requiresDiscovery ? { checkoutMachineName: 'North laptop' } : {});
        if (!requiresDiscovery) expect(contexts.at(-1)?.surface.target).not.toHaveProperty('checkoutMachineName');
        expect(contexts.at(-1)?.subPath).toBe('runs/42');
        expect(contexts[0]?.surface.target).toMatchObject({ checkout: { rootPath: expectedRootPath } });
        if (width === 390) {
            const pageIds = ids.map(id => `plugin:${pluginId}:${id}`);
            expect(screen.findByType(ProjectCockpitTabBar).props.pages.map((page: { id: string }) => page.id))
                .toEqual(expect.arrayContaining(pageIds));
            const more = () => screen.root.findAllByType(Reflect.get(DetailPhoneMoreMenu, 'type'))
                .find(menu => menu.props.testIDPrefix === 'project-cockpit')?.findByType(DropdownMenu);
            // More builds its rows when a person opens it.
            await act(async () => more()!.props.onOpenChange(true));
            expect(more()?.props.items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(pageIds));
            await act(async () => more()!.props.onOpenChange(false));
        }
        expect(projectLastActiveRootPathState.read(preferenceKeys.storageKey)).toBe(expectedRootPath);
        expect(projectLastActiveWorktreeIdState.read(preferenceKeys.storageKey)).toBe(expectedWorktreeId);
        expect(settingsWrite).not.toHaveBeenCalled();
        await screen.update(render('runs/42/page', true));
        await vi.waitFor(() => expect(contexts.at(-1)?.subPath).toBe('runs/42/page'));
        await screen.update(render('runs/42/page', true, false));
        expect(screen.findHostByTestId('external-project-builds')).not.toBeNull();
        await screen.update(render('runs/42/page', false));
        // A hidden live page keeps its host (f8a91835a23) and is no longer presented.
        const kept = screen.root.findAllByType(Reflect.get(RetainedPanelSurface, 'type'))
            .filter(surface => surface.findAllByProps({ testID: 'external-project-builds' }).length > 0);
        expect(kept.some(surface => surface.props.isActive === false)).toBe(true);
        expect(siblingRenders).toBe(0);
        if (!requiresDiscovery) expect(daemon.mock.calls).toHaveLength(0);
        if (width === 390) {
            await screen.update(render('', true, true, true));
            expect(screen.findByType(ProjectCockpitTabBar).props.pages.map((page: { id: string }) => page.id))
                .toEqual(expect.arrayContaining(ids.map(id => `plugin:${pluginId}:${id}`)));
            expect(siblingRenders).toBe(0);
        }
        await screen.unmount();
    });
});
