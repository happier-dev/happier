import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiResourceSnapshot, PluginUiResourceProjection as PluginUiResourceValueProjection } from '@happier-dev/plugin-ui/hostApi';
import type { Disposable, PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installNativeRuntimeFetchBoundaryForTest } from '@/dev/testkit/harness/nativeRuntimeFetch';
import { createPluginAccountResourceClient } from './pluginAccountResourceClient';
import { createPluginSurfaceActionHostApi } from './pluginSurfaceActionDispatch';
import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { useLivePluginResource, usePluginResource } from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiResourceStore, createPluginUiHostApiResourceClient } from '@happier-dev/plugin-ui/advanced';
import { widgetProjectionOf, widgetInstalledPackage, widgetExecutionOrigin } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { createBoundPluginSurfaceController, type BoundPluginSurfaceFacts } from './boundPluginSurfaceController';
import { createPluginContextualResourceReadClient, createPluginSurfaceResourceReadHandler, readPluginResourceStoreSnapshot } from './pluginSurfaceResourceRead';
import { createPluginContextualResourceWatchClient, createPluginSurfaceResourceWatchHandlers } from './pluginSurfaceResourceWatch';
import { DeclarativeWidgetDocument } from '@/components/widgets/DeclarativeWidgetDocument';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { resolveRightSidebarPluginTabs } from '@/components/appShell/rightSidebar/rightSidebarPluginTabs';
import { PluginRightSidebarCountState, readPluginRightSidebarCount, pluginRightSidebarCountHasContent } from '@/components/appShell/rightSidebar/rightSidebarPluginCount';
import { PluginDeclarativeDocumentV1Schema} from '@happier-dev/protocol/plugins/contributions/ui/declarative-document-authoring';
import { createWorkBoardV1, buildWorkBoardWidgetKeyV1, type WorkBoardWidgetPlacementV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { BoardCanvas, type BoardCanvasWidgetRender } from '@/components/boards/canvas/BoardCanvas';
import { projectBoardMembership } from '@/components/boards/model/boardMembership';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import type { WorkBoardEntityBinding } from '@/components/boards/model/workBoardEntityBinding';
import { resolveDeclarativeDataResourceBinding } from './declarativeDataSource';
import { HappierDataMetric, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { createWidgetSnapshotCaptureSlot, WidgetSnapshotCaptureContext } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { WidgetSnapshotConfirmPanel } from '@/components/widgets/definitions/WidgetSnapshotConfirmPanel';
import { t } from '@/text';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { RightSidebarActionRail } from '@/components/appShell/rightSidebar/RightSidebarActionRail';
import { Modal } from '@/modal';
import type { NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import type { PluginUiPhysicalSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { readPluginProjectTarget } from './pluginSurfaceContext';
import { resolvePluginSidebarResourceContext } from './pluginSurfaceMountBinding';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import type { PluginUiProjectionModel, PluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { selectPluginRightSidebarTabPlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { readProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { createPluginMountedResourceDemand } from './pluginMountedResourceDemand';
import { DeploymentTelemetryPanel } from '@/components/projects/deployments/DeploymentTelemetryPanel';
import { TelemetryExceptionSummary } from '@/components/projects/deployments/TelemetryExceptionSummary';
import { ServiceColumnResourceBatch, ServiceColumnResources, useServiceColumnValue, type ServiceColumnDemand, type ServiceColumnValue } from '@/components/projects/deployments/ServiceColumnResources';
import { admitPluginListFilterFieldV1, PluginServiceListFieldResourceInputV1Schema } from '@happier-dev/plugin-sdk/ui';
import { createServiceColumnSource } from '../../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/list-extension-source';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { derivePluginDaemonContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import { createPluginRegistrationScope } from '@/sync/domains/plugins/registrationScope';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_RESOURCE_REF_V1, DATABASE_PLUGIN_ID_V1, TELEMETRY_REQUESTS_WINDOW_MS_V1 } from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { projectTelemetryCaptureResourceDemandV1 } from '@happier-dev/protocol/daemon/machineServiceLogsResource';

it.each([
    { case: 'mounts at most two added Services byline facts at phone width and reads their scalars without trends', wideColumn: false, keyed: true },
    { case: 'folds a drawn Services column into one byline fact and drops its history demand', wideColumn: true, keyed: false },
    { case: 'shows the same keyed Services fact in a column and a folded byline when another scalar shares the Resource', wideColumn: true, keyed: true },
])('$case', async ({ wideColumn, keyed }) => {
    const requests: unknown[] = [];
    const latencyTrend = [{ at: 100, value: 1000 }, { at: 200, value: 1234.567 }];
    const errorsTrend = [{ at: 100, value: 0.1 }, { at: 200, value: 0.2 }];
    const harness = await createPortableAccountResourceHarness({
        read({ context }) {
            if (context.kind !== 'surface') throw new Error('Expected Services surface');
            const input = PluginServiceListFieldResourceInputV1Schema.parse(context.launchInput);
            requests.push(input);
            const trendFacts = 'trendFacts' in input && Array.isArray(input.trendFacts) ? input.trendFacts : [];
            const fact = (id: string, value: number, trend: typeof latencyTrend) => ({
                value, ...(trendFacts.includes(id) ? { trend } : {}),
            });
            return JSON.stringify({ items: input.environmentIds.map(environmentId => ({
                environmentId, value: keyed ? 38 : 1234.567,
                ...(!keyed && input.includeTrend !== false ? { trend: latencyTrend } : {}),
                facts: { ...(keyed ? { latency: fact('latency', 1234.567, latencyTrend) } : {}),
                    errors: fact('errors', 0.2, errorsTrend), issues: { value: 9 }, timeouts: { value: 0 } },
            })) });
        },
        observe() { return { dispose() {} }; },
    }, {}, 'surface');
    const { DeploymentEnvironmentRows, SERVICES_APPS_COLLECTION_ID } = await import('@/components/projects/deployments/DeploymentEnvironmentRows');
    const { scope } = harness.account.lifetime;
    const manifest = PluginManifestV2Schema.parse(definePlugin({
        id: harness.pluginId, version: '1.0.0',
        ui: { listExtensions: { facts: { entity: 'service',
            filterFields: [
                { id: 'latency', title: 'Latency', value: { kind: 'number' as const, unit: 'ms' },
                    ...(wideColumn ? { column: { width: 128, priority: 20 } } : {}) },
                { id: 'errors', title: 'Errors', value: { kind: 'number' as const, unit: '1' },
                    ...(wideColumn ? { column: { width: 104, priority: 19 } } : {}) },
                { id: 'issues', title: 'Issues', value: { kind: 'number' as const, unit: '{issue}' } },
                ...(wideColumn && keyed ? [{
                    id: 'timeouts', title: 'Timeouts', value: { kind: 'number' as const, unit: '{timeout}' },
                    column: { width: 104, priority: 18 },
                }] : []),
            ].map(field => ({ ...field, byline: true, source: { resource: 'status',
                ...(field.id === 'latency' && !keyed ? {} : field.id === 'issues' || field.id === 'timeouts'
                    ? { fact: field.id } : { fact: field.id, trend: true as const }) } })),
        } } },
    }).manifest);
    const declarations = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined,
        widgetInstalledPackage(harness.pluginId, 'Service facts'));
    const projection = { ...declarations, resourcesById: harness.input.resourcesById };
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: projection, accountLifetime: harness.account.lifetime, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, serverId: scope.serverId, machineId: null, platform: 'web',
        clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}>
        <DeploymentEnvironmentRows testID="phone-services" accessibilityLabel="Services" serverId={scope.serverId}
            lifetime={harness.account.lifetime} columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} items={[{
                environment: createDeploymentEnvironmentHeaderV1({ id: 'env-phone', serverId: scope.serverId }),
                currentDeployment: { ...createDeploymentReceiptHeaderV1({ state: 'succeeded' }), commitSubject: 'Ship the storefront' },
                title: 'Storefront',
            }]} />
    </AppShellPluginUiProjectionValueProvider>);
    try {
        if (wideColumn) {
            await act(async () => {
                screen.findHostByTestId('phone-services.table:stage')!.props.onLayout({ nativeEvent: { layout: { width: 1440, height: 640 } } });
            });
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Issues 9'));
        if (wideColumn) {
            const errors = buildQualifiedPluginContributionKey({ pluginId: harness.pluginId, localId: 'errors' });
            expect(screen.findByTestId(`phone-services.row.env-phone:column:${errors}`)).not.toBeNull();
            expect(screen.getTextContent()).toContain('20%');
            const field = buildQualifiedPluginContributionKey({ pluginId: harness.pluginId, localId: 'latency' });
            expect(screen.findByTestId(`phone-services.row.env-phone:column:${field}`)).not.toBeNull();
            const series = screen.findAll(node => node.type === StackedSeriesChart);
            for (const [id, trend] of [[field, latencyTrend], [errors, errorsTrend]] as const) {
                expect.soft(series.find(chart => chart.props.series[0]?.id === id)?.props.series[0].points).toEqual(
                    trend.map(point => ({ id: String(point.at), x: point.at, y: point.value })));
            }
            expect(screen.getTextContent()).not.toMatch(/Latency\s+1[.,\s]/u);
            expect(screen.findAll(node => typeof node.props.accessibilityLabel === 'string'
                && node.props.accessibilityLabel.includes('Latency')
                && /1[,\s]?234[.,]567/u.test(node.props.accessibilityLabel)).length).toBeGreaterThan(0);
        }
        await act(async () => {
            screen.findHostByTestId('phone-services.table:stage')!.props.onLayout({ nativeEvent: { layout: { width: 390, height: 640 } } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Latency'));
        expect(screen.getTextContent()).toContain('Ship the storefront');
        expect(screen.getTextContent()).toContain('Errors 20%');
        expect.soft(screen.getTextContent()).not.toContain('Issues 9');
        expect.soft(screen.findAll(node => typeof node.props.accessibilityLabel === 'string'
            && node.props.accessibilityLabel.includes('Latency')
            && /1[,\s]?234[.,]567/u.test(node.props.accessibilityLabel)).length).toBeGreaterThan(0);
        // The folded fact's full readout (value, unit, source) is held above the finger for a long press, then let go.
        const latency = `phone-services.row.env-phone:byline:${buildQualifiedPluginContributionKey({ pluginId: harness.pluginId, localId: 'latency' })}`;
        await act(async () => { screen.findHostByTestId(latency)!.props.onLongPress(); });
        await vi.waitFor(() => expect(screen.findByTestId(`${latency}-tooltip`)).not.toBeNull());
        const readout = screen.findAll(node => node.props.testID === `${latency}-tooltip` && typeof node.props.label === 'string')[0];
        expect(readout?.props.label).toMatch(/^Latency 1[,\s]?234[.,]567 ms · Service facts/u);
        await act(async () => { screen.findHostByTestId(latency)!.props.onPressOut(); });
        expect(screen.findByTestId(`${latency}-tooltip`)).toBeNull();
        const request = { entity: 'service', serverId: scope.serverId, environmentIds: ['env-phone'] };
        await vi.waitFor(() => expect(requests).toEqual(wideColumn
            ? [{ ...request, ...(keyed ? { includeTrend: false, trendFacts: ['errors', 'latency'] } : { trendFacts: ['errors'] }) },
                { ...request, includeTrend: false }]
            : [{ ...request, includeTrend: false }]));
        expect(screen.findAll(node => node.type === StackedSeriesChart)).toHaveLength(0);
    } finally { await screen.unmount(); unpublish(); await harness.dispose(); }
});

it('renders compact Services counts with exact readouts and omits the zero issue byline', async () => {
    const { ServiceColumnCell, ServiceBylineFact } = await import('@/components/projects/deployments/ServiceColumnCell');
    const { Tooltip } = await import('@/components/ui/overlays/Tooltip');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const count = 1_234_567;
    const harness = await createPortableAccountResourceHarness({
        read({ context }) {
            if (context.kind !== 'surface') throw new Error('Expected Services surface');
            const { environmentIds } = PluginServiceListFieldResourceInputV1Schema.parse(context.launchInput);
            return JSON.stringify({ items: environmentIds.map(environmentId => ({
                environmentId, value: count, trend: [{ at: 100, value: 100 }, { at: 200, value: 200 }],
                facts: { issues: { value: environmentId === 'complete' ? 0 : null } },
            })) });
        },
        observe() { return { dispose() {} }; },
    }, {}, 'surface');
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById: harness.input.resourcesById,
        installedPackagesById: { [harness.pluginId]: widgetInstalledPackage(harness.pluginId, 'Service facts') } };
    const fieldFor = (id: string, unit: string, title: string) => {
        const admitted = admitPluginListFilterFieldV1({ pluginId: harness.pluginId, factKeys: new Set(), field: {
            id, title, source: { resource: 'status', ...(id === 'issues' ? { fact: id } : {}) },
            value: { kind: 'number', unit },
        } });
        if (admitted.kind !== 'admitted') throw new Error('Expected public number field');
        return { key: admitted.field.id, title, field: admitted.field, source: 'Service facts', description: title,
            pluginId: harness.pluginId, minWidth: 112, priority: 20, listColumn: true as const };
    };
    const requests = fieldFor('requests', '{request}', 'Requests');
    const issues = fieldFor('issues', '{issue}', 'Open issues');
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const screen = await renderScreen(<ServiceColumnResources projection={projection} lifetime={harness.account.lifetime}>
        <ServiceColumnCell column={requests} environmentId="complete" collectorMachineId={null} />
        <ServiceColumnCell column={issues} environmentId="complete" collectorMachineId={null} />
        <ServiceColumnCell column={issues} environmentId="incomplete" collectorMachineId={null} />
        <ServiceBylineFact fact={issues} environmentId="complete" collectorMachineId={null} testID="zero-issues-byline" />
    </ServiceColumnResources>);
    try {
        const readout = (label: string) => screen.findAllByType(Tooltip).find(node => node.props.label.startsWith(label));
        await vi.waitFor(() => expect(readout('Requests 1,234,567')).toBeDefined());
        expect.soft(screen.getTextContent()).toContain('1.2M');
        expect.soft(screen.getTextContent()).not.toContain('1,234,567');
        expect.soft(screen.findAllByType(StackedSeriesChart)).toHaveLength(1);
        await vi.waitFor(() => expect(readout('Open issues 0')).toBeDefined());
        expect.soft(readout('Open issues Unavailable')).toBeDefined();
        expect.soft(screen.getTextContent()).toContain('—');
        expect.soft(screen.findHostByTestId('zero-issues-byline')).toBeNull();
    } finally { await screen.unmount(); unpublish(); await harness.dispose(); }
});

it('collects only mounted Services fields into one Resource batch and releases hidden fields', async () => {
    let reads = 0;
    let observers = 0;
    const batches: string[][] = [];
    const harness = await createPortableAccountResourceHarness({
        read(options) {
            reads++;
            if (options.context.kind !== 'surface') throw new Error('Expected Services surface');
            const { environmentIds: ids } = PluginServiceListFieldResourceInputV1Schema.parse(options.context.launchInput);
            batches.push(ids);
            return JSON.stringify({ items: ids.map((environmentId, index) => ({ environmentId, value: index })) });
        },
        observe() { observers++; return { dispose() { observers--; } }; },
    }, {}, 'surface');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById: harness.input.resourcesById,
        installedPackagesById: { [harness.pluginId]: widgetInstalledPackage(harness.pluginId, 'Public service fields') } };
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const admitted = admitPluginListFilterFieldV1({ pluginId: harness.pluginId, factKeys: new Set(), field: {
        id: 'requests', title: 'Requests', source: { resource: 'status' }, value: { kind: 'number', unit: '{request}' },
    } });
    if (admitted.kind !== 'admitted') throw new Error('Expected public number field');
    const { field } = admitted;
    const ids = Array.from({ length: 40 }, (_, index) => `environment-${index}`);
    function Cell(props: Readonly<{ id: string; collector: string | null }>) {
        const value = useServiceColumnValue({ environmentId: props.id, collectorMachineId: props.collector,
            pluginId: harness.pluginId, field });
        return <Text testID={props.id}>{String(value?.value ?? 'unknown')}</Text>;
    }
    function App(props: Readonly<{ shown: boolean; collectors?: boolean }>) {
        return <PluginContextualResourceStoreProvider><ServiceColumnResources projection={projection} lifetime={harness.account.lifetime}>
            {props.shown ? ids.map((id, index) => <Cell key={id} id={id} collector={props.collectors ? `machine-${index % 2}` : null} />) : null}
        </ServiceColumnResources></PluginContextualResourceStoreProvider>;
    }
    const screen = await renderScreen(<App shown={false} />);
    try {
        expect(reads).toBe(0);
        await act(async () => { screen.tree.update(<App shown />); });
        await vi.waitFor(() => expect(screen.findByTestId(ids[0]!)?.props.children).toBe('0'));
        expect(reads).toBe(1);
        expect(batches[0]).toHaveLength(40);
        expect(observers).toBe(1);
        await act(async () => { screen.tree.update(<App shown={false} />); });
        await vi.waitFor(() => expect(observers).toBe(0));
        expect(reads).toBe(1);
        await act(async () => { screen.tree.update(<App shown collectors />); });
        await vi.waitFor(() => expect(reads).toBe(2));
        expect(batches[1]).toEqual(batches[0]);
        expect(observers).toBe(1);
        await screen.unmount();
        await vi.waitFor(() => expect(observers).toBe(0));
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
    } finally { await screen.unmount(); unpublish(); await harness.dispose(); }
});

it.each([true, false])('publishes the selected collector’s Services snapshot with trend demand %s', async includeTrend => {
    installLiveResourceRpc();
    const account = await createAccountLifetime({ accountId: 'service-collector' });
    const { scope } = account.lifetime;
    const resource = { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId };
    const fieldId = includeTrend ? 'requests' : 'http-p95';
    const admitted = admitPluginListFilterFieldV1({ pluginId: resource.pluginId, factKeys: new Set(), field: {
        id: fieldId, title: fieldId, source: { resource: resource.localId, ...(includeTrend ? {} : { fact: fieldId }) },
        value: { kind: 'number', unit: includeTrend ? '{request}' : 'ms' },
        ...(includeTrend ? {} : { byline: true }),
    } });
    if (admitted.kind !== 'admitted') throw new Error('Expected public number field');
    const owner = createPluginMountedResourceDemand<ServiceColumnDemand, ServiceColumnValue>();
    const environmentIds = ['app', 'neighbor'];
    const demands = environmentIds.map(environmentId => ({ key: environmentId, environmentId,
        collectorMachineId: 'machine-1', field: admitted.field, resource, includeTrend }));
    const release = demands.map(demand => owner.mount(demand.key, demand));
    const launchInput = { entity: 'service', serverId: scope.serverId, environmentIds,
        ...(includeTrend ? {} : { includeTrend: false }) };
    const exact = { ...binding(account.lifetime), pluginId: resource.pluginId,
        context: { kind: 'surface' as const, mountInstanceKey: 'services', launchInput } };
    machineResourceRpc.read.mockResolvedValue({ supported: true,
        result: { ok: false, reason: 'unavailable', code: 'deployment_target_role_unavailable' } });
    const until = 1795772248737;
    const start = 1795772245827;
    const fractionalEnd = 1795772247409.9998;
    const rows = [5, 1].map((value, index) => {
        const provenance = { basis: 'metric_points', producers: [{ serviceName: 'DBW R4 control', serviceVersion: 'R4 control' }],
            window: { since: until - TELEMETRY_REQUESTS_WINDOW_MS_V1, until }, observedWindow: { since: start, until },
            completeness: 'complete', reasons: ['missing_intervals'] };
        return { environmentId: environmentIds[index], value, provenance,
            facts: { 'http-p95': { value: index === 0 ? 4750 : 2000, provenance } },
            trend: includeTrend ? (index === 0 ? [{ at: 1795772245844, value: 1 }, { at: fractionalEnd, value: 1 },
                { at: fractionalEnd, value: 1 }, { at: until, value: 2 }] : [{ at: until, value }]) : [] };
    });
    const result = { ...resourceResponse('a').result, resource, bytesBase64: Buffer.from(JSON.stringify({ items: rows })).toString('base64') };
    const transport = await import('@/sync/api/externalActionAccountTransport');
    const followEnded = createDeferred<void>();
    const original = vi.spyOn(transport, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
        const continuation = request.resourceContinuation;
        if (!continuation || continuation.params.resource.hostRead !== 'telemetry.capture') throw new Error('Expected collector continuation');
        expect(projectTelemetryCaptureResourceDemandV1(continuation.params.resource)).toEqual(launchInput);
        if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) return { ok: true, result };
        if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) throw new Error('Expected a pushed subscription');
        const opened = watchOpenResponse(continuation.params.subscriptionId, 'a').result;
        request.onHostResourceFrame?.(opened);
        const signal = request.signal!;
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        followEnded.resolve(undefined);
        return { ok: true, result: opened };
    });
    const screen = await renderScreen(<PluginContextualResourceStoreProvider><ServiceColumnResourceBatch owner={owner}
        demands={demands} binding={exact} resource={resource} /></PluginContextualResourceStoreProvider>);
    try {
        await vi.waitFor(() => expect(owner.read('app')?.value).toBe(includeTrend ? 5 : 4750));
        expect(owner.read('neighbor')?.value).toBe(includeTrend ? 1 : 2000);
        expect(owner.read('app')?.trend?.map(point => point.at) ?? []).toEqual(includeTrend ? [1795772245844, fractionalEnd, fractionalEnd, until] : []);
        await vi.waitFor(() => expect(original.mock.calls.map(([request]) => request.resourceContinuation?.method).sort()).toEqual([
            RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
        ].sort()));
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        expect(machineResourceRpc.next).not.toHaveBeenCalled();
        await screen.unmount();
        await followEnded.promise;
    } finally { await screen.unmount(); release.forEach(dispose => dispose()); original.mockRestore(); }
});

it('opens the mounted Workbench Queries host watch before one signed baseline and ends it on mount retirement', async () => {
    installLiveResourceRpc();
    const account = await createAccountLifetime({ accountId: 'workbench-requester' });
    const { scope } = account.lifetime;
    const fixture = createDatabaseDescriptorV1Fixture().target;
    const action = parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1);
    if (fixture.kind !== 'worktree' || fixture.workspace.kind === 'managed' || !action) throw new Error('Expected a local database and Queries Action');
    const databaseTarget = { ...fixture, accountId: scope.accountId, workspace: { ...fixture.workspace, serverId: scope.serverId } };
    const { machineId, workspaceId } = databaseTarget.workspace;
    const input = projectNativeJsonValueForTransport({ databaseTarget, page: { limit: 20 }, source: {
        kind: 'worktree', serverId: scope.serverId, machineId, workspaceId, projectId: databaseTarget.projectKey,
    } });
    const reference = { hostRead: 'telemetry.capture' as const, input: { action, input } };
    const resource = { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId };
    const transport = await import('@/sync/api/externalActionAccountTransport');
    const methods: string[] = [];
    let publish: (() => void) | undefined;
    let watchSignal: AbortSignal | undefined;
    const ended = createDeferred<void>();
    let marker = 'a';
    const signed = vi.spyOn(transport, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
        const continuation = request.resourceContinuation;
        if (!continuation || continuation.params.resource.hostRead !== 'telemetry.capture') throw new Error('Expected signed Capture Resource');
        expect(continuation.params.machineId).toEqual(machineId);
        expect(projectTelemetryCaptureResourceDemandV1(continuation.params.resource)).toEqual({ view: 'queries', input });
        methods.push(continuation.method);
        if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
            return { ok: true, result: { ...resourceResponse(marker).result, resource, bytesBase64: Buffer.from(marker).toString('base64') } };
        }
        if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) throw new Error('Expected a pushed watch');
        const { subscriptionId } = continuation.params;
        const opened = watchOpenResponse(subscriptionId, marker).result;
        publish = () => request.onHostResourceFrame?.(invalidatedResponse(subscriptionId, marker).result);
        request.onHostResourceFrame?.(opened);
        watchSignal = request.signal;
        if (!watchSignal?.aborted) await new Promise<void>(resolve => watchSignal?.addEventListener('abort', () => resolve(), { once: true }));
        ended.resolve(undefined);
        return { ok: true, result: opened };
    });
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'database-workbench', surfaceId: 'workbench-queries-native',
        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [],
        accountLifetime: account.lifetime, machineId, serverId: scope.serverId, occurrenceId: 'workbench-occurrence',
        interactionEnabled: true, daemonInteractionEnabled: true,
    } });
    try {
        const entry = controller.resourceStore?.getEntry(reference);
        if (!entry) throw new Error('Expected mounted Workbench Resource store');
        expect(methods).toEqual([]);
        const read = () => entry.getSnapshot().value?.digest;
        const release = entry.subscribe(() => {}, true);
        await vi.waitFor(() => expect(read()).toEqual(resourceResponse('a').result.digest));
        expect(methods).toEqual([RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ]);
        const releasePeer = entry.subscribe(() => {}, true);
        release();
        expect(watchSignal?.aborted).toBe(false);
        marker = 'b';
        publish?.();
        await vi.waitFor(() => expect(read()).toEqual(resourceResponse('b').result.digest));
        expect(methods).toEqual([RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ,
            RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ]);
        controller.dispose();
        await ended.promise;
        expect(watchSignal?.aborted).toBe(true);
        expect(entry.getSnapshot().error?.code).toBe('plugin_surface_retired');
        releasePeer();
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        expect(machineResourceRpc.next).not.toHaveBeenCalled();
    } finally { controller.dispose(); signed.mockRestore(); }
});

it('batches mounted Services subjects once at the real Resource boundary and preserves measured zero and missing rows', async () => {
    installLiveResourceRpc();
    const account = await createAccountLifetime({ accountId: 'service-columns' });
    let fixtureReads = 0;
    const selectedValues = { zero: 0, busy: 7, outside: 23 };
    const fixture = createServiceColumnSource(() => fixtureReads++, selectedValues);
    const parsed = parsePluginManifest(fixture.manifest);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
    const registration = createPluginRegistrationScope({ pluginId: fixture.manifest.id, target: { realm: 'daemon' },
        rights: derivePluginDaemonContributionRegistrationRights(parsed.manifest.contributes) });
    await fixture.activate(registration.api);
    const producer = registration.commit().find(row => row.family === 'resources');
    if (!producer || producer.family !== 'resources') throw new Error('Expected public Resource registration');
    const field = parsed.manifest.contributes?.ui?.listExtensions?.[0]?.filterFields?.[0];
    const admitted = admitPluginListFilterFieldV1({ pluginId: fixture.manifest.id, factKeys: new Set(), field });
    if (admitted.kind !== 'admitted') throw new Error('Expected public number field');
    const owner = createPluginMountedResourceDemand<ServiceColumnDemand, ServiceColumnValue>();
    const demands = ['zero', 'busy', 'missing'].map(environmentId => ({ key: environmentId, environmentId,
        collectorMachineId: 'machine-1', field: admitted.field, resource: { pluginId: fixture.manifest.id, localId: producer.localId }, includeTrend: true }));
    const releases = demands.map(demand => owner.mount(demand.key, demand));
    const exact = { ...binding(account.lifetime), pluginId: fixture.manifest.id, context: { kind: 'surface' as const, mountInstanceKey: 'services',
        launchInput: { entity: 'service', serverId: account.lifetime.scope.serverId, environmentIds: demands.map(demand => demand.environmentId) } } };
    let unavailable = false;
    let malformed = false;
    machineResourceRpc.read.mockImplementation(async () => {
        if (unavailable) return { supported: true, result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } };
        if (malformed) {
            const response = resourceResponse('d');
            return { ...response, result: { ...response.result, resource: demands[0]!.resource, kind: 'asset',
                bytesBase64: Buffer.from(JSON.stringify({ items: [{ environmentId: 'busy', value: { malformed: true } }] })).toString('base64') } };
        }
        const bytes = await producer.value.read(createTestResourceInvocationContext({ context: exact.context }));
        const response = resourceResponse(selectedValues.busy === 7 ? 'a' : 'b');
        return { ...response, result: { ...response.result,
            resource: demands[0]!.resource, kind: 'asset', bytesBase64: Buffer.from(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes).toString('base64') } };
    });
    const screen = await renderScreen(<PluginContextualResourceStoreProvider><ServiceColumnResourceBatch owner={owner}
        demands={demands} binding={exact} resource={demands[0]!.resource} /></PluginContextualResourceStoreProvider>);
    const notifyBusy = vi.fn();
    const notifyZero = vi.fn();
    const unsubscribeBusy = owner.subscribe('busy', notifyBusy);
    const unsubscribeZero = owner.subscribe('zero', notifyZero);
    try {
        await vi.waitFor(() => expect(owner.read('busy')?.value).toBe(7));
        expect(owner.read('zero')?.value).toBe(0);
        expect(owner.read('zero')).toEqual({
            value: 0,
            provenance: {
                basis: 'metric_points',
                producers: [{ serviceName: 'acme-web', serviceVersion: '1.0.0' }],
                window: { since: 0, until: 100 },
                observedWindow: { since: 10, until: 90 },
                completeness: 'partial',
                reasons: ['missing_intervals'],
            },
            trend: [{ at: 50, value: null }, { at: 100, value: 0 }],
        });
        expect(owner.read('missing')?.value).toBeNull();
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(fixtureReads).toBe(1);
        expect(machineResourceRpc.read.mock.calls[0]?.[1].context.launchInput.environmentIds).toEqual(['zero', 'busy', 'missing']);
        expect(owner.read('outside')).toBeNull();
        const freshnessId = `services.columns.${fixture.manifest.id}.${producer.localId}.machine-1.freshness`;
        expect(screen.findByTestId(freshnessId)).toBeNull();
        const refresh = async () => {
            const lease = acquirePluginContextualResourceStore(exact)!;
            try {
                const entry = lease.store.getEntry(demands[0]!.resource);
                await act(async () => { await entry.refresh(); });
                return entry.getSnapshot();
            } finally { lease.dispose(); }
        };
        notifyBusy.mockClear();
        notifyZero.mockClear();
        selectedValues.outside++;
        await refresh();
        expect(notifyBusy).not.toHaveBeenCalled();
        expect(notifyZero).not.toHaveBeenCalled();
        malformed = true;
        const invalid = await refresh();
        expect(invalid).toMatchObject({ digest: resourceResponse('d').result.digest, freshness: 'fresh' });
        expect(invalid.error).toBeUndefined();
        await vi.waitFor(() => expect(screen.findHostByTestId(`${freshnessId}-action`)).not.toBeNull());
        expect(owner.read('busy')?.value).toBe(7);
        malformed = false;
        unavailable = true;
        await act(async () => { await screen.findHostByTestId(`${freshnessId}-action`)!.props.onPress(); });
        await vi.waitFor(() => expect(screen.findByTestId(freshnessId)).not.toBeNull());
        // The person reads a sentence, never the failure's own code or message.
        expect(screen.getTextContent()).not.toContain('plugin_resource_unavailable');
        expect(owner.read('busy')?.value).toBe(7);
        unavailable = false;
        selectedValues.busy++;
        await act(async () => { await screen.findHostByTestId(`${freshnessId}-action`)!.props.onPress(); });
        await vi.waitFor(() => expect(owner.read('busy')?.value).toBe(8));
        expect(screen.findByTestId(freshnessId)).toBeNull();
        expect(owner.read('zero')?.value).toBe(0);
        expect(notifyBusy).toHaveBeenCalledTimes(1);
        expect(notifyZero).not.toHaveBeenCalled();
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(5);
        // Adding a mounted Environment changes this collector's admitted occurrence while the original cell stays mounted.
        const replacement = { ...exact, context: { ...exact.context, launchInput: { ...exact.context.launchInput,
            environmentIds: [...exact.context.launchInput.environmentIds, 'new-environment'] } } };
        const added = { ...demands[0]!, key: 'new-environment', environmentId: 'new-environment' };
        releases.push(owner.mount(added.key, added));
        machineResourceRpc.read.mockResolvedValue({ supported: true,
            result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } });
        await screen.update(<PluginContextualResourceStoreProvider><ServiceColumnResourceBatch owner={owner}
            demands={[...demands, added]} binding={replacement} resource={demands[0]!.resource} /></PluginContextualResourceStoreProvider>);
        await vi.waitFor(() => expect(machineResourceRpc.read.mock.calls.length).toBeGreaterThanOrEqual(6));
        expect.soft(owner.read('busy')?.value).toBe(8);
        const empty = resourceResponse('c');
        machineResourceRpc.read.mockResolvedValue({ ...empty, result: { ...empty.result,
            resource: demands[0]!.resource, kind: 'asset', bytesBase64: Buffer.from(JSON.stringify({ items: [] })).toString('base64') } });
        const beforeEmpty = machineResourceRpc.read.mock.calls.length;
        const replacementLease = acquirePluginContextualResourceStore(replacement)!;
        try { await act(async () => { await replacementLease.store.getEntry(demands[0]!.resource).refresh(); }); }
        finally { replacementLease.dispose(); }
        expect(machineResourceRpc.read.mock.calls.length).toBeGreaterThan(beforeEmpty);
        await vi.waitFor(() => expect(owner.read('busy')?.value).toBeNull());

        const replacementEntry = acquirePluginContextualResourceStore(replacement)!;
        try {
            const entry = replacementEntry.store.getEntry(demands[0]!.resource);
            const reread = async () => { await act(async () => { await entry.refresh(); }); };
            machineResourceRpc.read.mockResolvedValue({ ...empty, result: { ...empty.result, resource: demands[0]!.resource,
                kind: 'asset', digest: resourceResponse('d').result.digest,
                bytesBase64: Buffer.from(JSON.stringify({ items: [{ environmentId: 'busy', value: 11 }] })).toString('base64') } });
            await reread();
            expect(owner.read('busy')?.value).toBe(11);
            machineResourceRpc.read.mockResolvedValue({ supported: true,
                result: { ok: false, reason: 'unavailable', code: 'plugin_resource_session_access_unavailable' } });
            await reread();
            expect(entry.getSnapshot().error?.code).toBe('plugin_resource_session_access_unavailable');
            expect(entry.getSnapshot().value).toBeUndefined();
            expect(owner.read('busy')).toBeNull();
        } finally { replacementEntry.dispose(); }
        await screen.unmount();
        releases.forEach(release => release());
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(2));
        expect([...owner.demands()]).toEqual([]);
        expect(owner.read('zero')).toBeNull();
    } finally {
        unsubscribeBusy();
        unsubscribeZero();
        await screen.unmount();
        releases.forEach(release => release());
        await registration.dispose();
    }
});

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
const connections: Awaited<ReturnType<typeof restoreServerAccountForTest>>[] = [];
afterEach(async () => {
    for (const connection of connections.splice(0).reverse()) await connection.dispose();
});

const machineResourceRpc = vi.hoisted(() => ({
    read: vi.fn(),
    open: vi.fn(),
    next: vi.fn(),
    close: vi.fn(),
}));

// Account-only cases measure zero daemon traffic in their own lifetime, not
// calls left by an earlier Machine-backed case in this shared boundary.
beforeEach(() => { for (const port of Object.values(machineResourceRpc)) port.mockClear(); });

// Mock only the daemon network boundary. Keep RPC request/response admission,
// contextual clients, Resource store, and watch pump real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: async (request: Readonly<{
        machineId: string;
        method: string;
        payload: Readonly<Record<string, unknown>>;
        signal?: AbortSignal;
    }>) => {
        const options = { ...request.payload, signal: request.signal };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) {
            await machineResourceRpc.close(request.machineId, options);
            return { ok: true };
        }
        const call = request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ
            ? machineResourceRpc.read
            : request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN
                ? machineResourceRpc.open
                : request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT
                    ? machineResourceRpc.next
                    : null;
        if (!call) throw new Error(`Unexpected daemon RPC: ${request.method}`);
        const response = await call(request.machineId, options);
        if (!response.supported) throw Object.assign(new Error(response.reason), { name: 'AbortError' });
        return response.result;
    },
}));

import {
    PluginContextualResourceState,
    PluginContextualResourceStoreProvider,
    type PluginContextualResourceBinding,
    usePluginContextualResourceStoreOwner,
    type PluginContextualResourceStoreOwner,
    acquirePluginContextualResourceStore,
    createPluginDeclaredResourceStore,
} from './PluginContextualResourceStoreProvider';

type AccountLifetime = PluginContextualResourceBinding['accountLifetime'];

it('shares an exact inactive Home Resource across independent credential consumers and releases only the last consumer', async () => {
    installLiveResourceRpc();
    const active = await createAccountLifetime({ accountId: 'account-a' });
    const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
    const { removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const home = await upsertServerProfileOnly({ serverUrl: 'http://contextual-other-home.test', name: 'Count test Home' });
    const written = await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: home.id },
        { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-b' })).toString('base64url')}.signature` });
    if (!written) throw new Error('Expected test credential write');
    const first = await renderHook(() => useServerCredentialAccountScopeBinding(home.id));
    const second = await renderHook(() => useServerCredentialAccountScopeBinding(home.id));
    let firstLease: ReturnType<typeof acquirePluginContextualResourceStore> = null;
    let secondLease: ReturnType<typeof acquirePluginContextualResourceStore> = null;
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    try {
        await vi.waitFor(() => { expect(first.getCurrent().binding?.scope.accountId).toBe('account-b');
            expect(second.getCurrent().binding?.scope.accountId).toBe('account-b'); });
        firstLease = acquirePluginContextualResourceStore(binding(first.getCurrent().binding!));
        secondLease = acquirePluginContextualResourceStore(binding(second.getCurrent().binding!));
        expect(firstLease).not.toBeNull();
        expect(secondLease).not.toBeNull();
        releaseFirst = firstLease!.store.getEntry(RESOURCE_ID).subscribe(() => {}, true);
        releaseSecond = secondLease!.store.getEntry(RESOURCE_ID).subscribe(() => {}, true);
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        releaseFirst();
        await first.unmount();
        expect(active.lifetime.isCurrent()).toBe(true);
        expect(machineResourceRpc.close).not.toHaveBeenCalled();
        releaseSecond();
        await second.unmount();
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
    } finally {
        releaseFirst(); releaseSecond(); firstLease?.dispose(); secondLease?.dispose();
        await first.unmount(); await second.unmount(); await written.rollback(); await removeServerProfile(home.id);
    }
});

it('selects content separately from numeric data without another read/watch or positive-to-positive layout work', async () => {
    installLiveResourceRpc();
    const account = await createAccountLifetime({ accountId: 'account-a' });
    const exact = binding(account.lifetime);
    let contentComputations = 0;
    let numericValue: string | null = null;
    const selectNumber = (snapshot: PluginUiResourceSnapshot | null) => snapshot?.value ? new TextDecoder().decode(snapshot.value.bytes) : null;
    const selectContent = (snapshot: PluginUiResourceSnapshot | null) => snapshot?.value ? Number(new TextDecoder().decode(snapshot.value.bytes)) > 0 : null;
    const screen = await renderScreen(<PluginContextualResourceStoreProvider>
        <PluginContextualResourceState binding={exact} resource={RESOURCE_ID} select={selectContent}>
            {content => { contentComputations += 1; return <Text testID="content">{String(content)}</Text>; }}
        </PluginContextualResourceState>
        <PluginContextualResourceState binding={exact} resource={RESOURCE_ID} select={selectNumber}>
            {count => { numericValue = count; return <Text>{String(count)}</Text>; }}
        </PluginContextualResourceState>
    </PluginContextualResourceStoreProvider>);
    try {
        await vi.waitFor(() => expect(numericValue).toBe('1'));
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        const before = contentComputations;
        machineResourceRpc.read.mockResolvedValue({ ...resourceResponse('b'), result: { ...resourceResponse('b').result, bytesBase64: 'Mg==' } });
        const lease = acquirePluginContextualResourceStore(exact)!;
        try { await act(async () => { await lease.store.getEntry(RESOURCE_ID).refresh(); }); }
        finally { lease.dispose(); }
        await vi.waitFor(() => expect(numericValue).toBe('2'));
        expect(contentComputations).toBe(before);
    } finally { await screen.unmount(); }
    await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
});

const RESOURCE_ID = 'control-state';

it('shows both labelled Project page counts before opening the page, sharing body demand and releasing hidden chrome demand', async () => {
    const { ProjectPageChromeCounts } = await import('@/components/projects/navigation/ProjectPageChromeCounts');
    const { ProjectShellHeader } = await import('@/components/projects/shell/ProjectShellHeader');
    const { resolveProjectPageCatalog } = await import('@/components/projects/detail/projectPageCatalog');
    const { resolvePluginRightSidebarCountBinding } = await import('@/components/appShell/rightSidebar/rightSidebarPluginCount');
    const account = await createAccountLifetime({ accountId: 'account-a' });
    let payload: unknown = { running: 2, failed: 1 };
    let revision = 0;
    const digestMarker = () => revision.toString(16);
    installLiveResourceRpc({
        read: () => {
            const resource = resourceResponse(digestMarker());
            return { ...resource, result: { ...resource.result,
                bytesBase64: Buffer.from(JSON.stringify(payload)).toString('base64') } };
        },
        openMarker: digestMarker,
    });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId,
            resourceKind: 'config', contentType: 'application/json', scope: 'surface', occurrenceId: 'occurrence-42' } });
    const destination = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'builds', rendererId: 'native',
        container: 'appPage', target: { kind: 'project' } })!;
    const placement: PluginUiPhysicalSurfacePlacementProjection = {
        id: `surfacePlacement:${pluginId}:builds`, descriptorId: 'builds', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Builds', counts: { resourceId: RESOURCE_ID,
            items: [{ field: 'running', label: 'Running' }, { field: 'failed', label: 'Failed' }] } },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    };
    const context = readProjectWidgetAreaContextV1({ serverId: account.lifetime.scope.serverId, activeCheckout: {
        id: 'checkout-a', projectKey: 'project-a', serverId: account.lifetime.scope.serverId, machineId: 'machine-1', rootPath: '/repo', createdAtMs: 1,
    }, authority: account.lifetime });
    const pages = resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'checkout-a', serverId: account.lifetime.scope.serverId },
        placements: [placement], policyContext: context.policyContext });
    const page = pages.at(-1)!;
    const descriptor = { tab: { placement, plugin: { pluginId, descriptorId: 'builds' }, counts: page.pluginPage!.counts },
        runtime: { pluginUiProjection: projection, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            accountLifetime: account.lifetime, interactionEnabled: true }, target: readPluginProjectTarget(context.target!) };
    let shown: readonly import('@/components/projects/navigation/ProjectPageChromeCounts').ProjectPageChromeDescriptor[] = [];
    const view = (hidden: boolean, body: boolean) => <PluginContextualResourceStoreProvider>
        <ProjectPageChromeCounts pages={pages} context={context} projection={projection} authority={account.lifetime}
            preferences={{ orderedIds: [], placements: { [page.id]: hidden ? 'hidden' : 'overflow' } }}>{counted => {
                shown = counted;
                return <ProjectShellHeader projectName="Project" checkout={null} pages={[counted[0]!]}
                    overflowPages={counted.slice(1)} activePage="overview" onSelectPage={() => {}} onNewSession={null} menuActions={[]} />
            }}</ProjectPageChromeCounts>
        {body ? <PluginRightSidebarCountState descriptor={descriptor}>{() => null}</PluginRightSidebarCountState> : null}
    </PluginContextualResourceStoreProvider>;
    const screen = await renderScreen(view(false, false));
    try {
        await vi.waitFor(() => {
            expect(shown.at(-1)?.count).toContain('Running 2');
            expect(shown.at(-1)?.count).toContain('Failed 1');
        });
        expect(shown.at(-1)?.counts).toEqual([{ field: 'running', label: 'Running', count: 2 },
            { field: 'failed', label: 'Failed', count: 1 }]);
        const baseline = shown;
        await screen.update(view(false, false));
        expect(shown).toBe(baseline);
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(machineResourceRpc.read.mock.calls[0]![1].context.target).toEqual(context.target);
        const refresh = async (next: unknown) => {
            payload = next; revision += 1;
            const lease = acquirePluginContextualResourceStore(resolvePluginRightSidebarCountBinding(descriptor)!)!;
            try { await act(async () => { await lease.store.getEntry(RESOURCE_ID).refresh(); }); }
            finally { lease.dispose(); }
        };
        await refresh({ running: 3, failed: 1 });
        await vi.waitFor(() => expect(shown.at(-1)?.count).toContain('Running 3'));
        expect(shown[0]).toBe(baseline[0]);
        expect(shown.at(-1)?.counts?.[1]).toBe(baseline.at(-1)?.counts?.[1]);
        const changed = shown;
        await refresh({ running: 3, failed: 1 });
        expect(shown).toBe(changed);
        await refresh({ running: null, failed: 1 });
        await vi.waitFor(() => expect(shown.at(-1)?.counts?.[0]?.count).toBeNull());
        // An unknown count is dropped from the label, not drawn as a dash; only non-zero counts are named.
        expect(shown.at(-1)?.count).toBe('Failed 1');
        await refresh({ running: 0, failed: 0 });
        await vi.waitFor(() => expect(shown.at(-1)?.counts?.[1]?.count).toBe(0));
        expect(shown.at(-1)?.count).toBeUndefined();
        const readsBeforeBody = machineResourceRpc.read.mock.calls.length;
        await screen.update(view(false, true));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(readsBeforeBody);
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        await screen.update(view(true, true));
        expect(machineResourceRpc.close).not.toHaveBeenCalled();
        await screen.update(view(true, false));
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
    } finally { await screen.unmount(); }
});

it('asks for a Project page count with the target the page itself gets when the folder is on a server', async () => {
    const { ProjectPageChromeCounts } = await import('@/components/projects/navigation/ProjectPageChromeCounts');
    const { resolveProjectPageCatalog } = await import('@/components/projects/detail/projectPageCatalog');
    const account = await createAccountLifetime({ accountId: 'account-a' });
    const serverId = account.lifetime.scope.serverId;
    installLiveResourceRpc({ read: () => ({ ...resourceResponse('a'), result: { ...resourceResponse('a').result,
        bytesBase64: Buffer.from('{"running":2}').toString('base64') } }) });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId,
            resourceKind: 'config', contentType: 'application/json', scope: 'surface', occurrenceId: 'occurrence-42' } });
    const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'builds', rendererId: 'native',
        container: 'appPage', target: { kind: 'project' } })!;
    const placement: PluginUiPhysicalSurfacePlacementProjection = {
        id: `surfacePlacement:${pluginId}:builds`, descriptorId: 'builds', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding, target: binding.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Builds', counts: { resourceId: RESOURCE_ID, items: [{ field: 'running', label: 'Running' }] } },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { machineId: 'machine-1', serverId, interactionEnabled: true, phase: 'current', executionOrigin },
    };
    const context = readProjectWidgetAreaContextV1({ serverId, activeCheckout: WorkspaceRefV1Schema.parse({
        v: 2, kind: 'managed', id: 'server-folder', serverId, managedId: 'server',
        controller: { machineId: 'machine-1', installationId: 'installation' }, projectKey: 'project-a', rootPath: '/srv/app', createdAtMs: 1,
    }), authority: account.lifetime });
    expect(context.target?.checkout).toMatchObject({ managedId: 'server' });
    const pages = resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'server-folder', serverId },
        placements: [placement], policyContext: context.policyContext });
    let shown: string | undefined;
    const screen = await renderScreen(<ProjectPageChromeCounts pages={pages} context={context} projection={projection}
        authority={account.lifetime}>{counted => { shown = counted.at(-1)?.count; return null; }}</ProjectPageChromeCounts>);
    try {
        await vi.waitFor(() => expect(shown).toContain('Running 2'));
        expect(machineResourceRpc.read.mock.calls[0]![1].context.target).toEqual(readPluginProjectTarget(context.target!));
    } finally { await screen.unmount(); }
});

it('keeps retained Project count demand stable across device placement reorder and a new earlier catalog page', async () => {
    const { ProjectPageChromeCounts } = await import('@/components/projects/navigation/ProjectPageChromeCounts');
    const { resolveProjectPageCatalog } = await import('@/components/projects/detail/projectPageCatalog');
    const account = await createAccountLifetime({ accountId: 'account-a' });
    installLiveResourceRpc({ read: () => ({ ...resourceResponse('a'), result: { ...resourceResponse('a').result,
        bytesBase64: Buffer.from('{"running":2,"failed":1}').toString('base64') } }) });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId,
            resourceKind: 'config', contentType: 'application/json', scope: 'surface', occurrenceId: 'occurrence-42' } });
    const context = readProjectWidgetAreaContextV1({ serverId: account.lifetime.scope.serverId, activeCheckout: {
        id: 'checkout-a', projectKey: 'project-a', serverId: account.lifetime.scope.serverId, machineId: 'machine-1', rootPath: '/repo', createdAtMs: 1,
    }, authority: account.lifetime });
    const placements = ['builds', 'releases'].map(localId => {
        const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: localId, rendererId: 'native', container: 'appPage', target: { kind: 'project' } })!;
        return { id: `surfacePlacement:${pluginId}:${localId}`, descriptorId: localId, pluginId, occurrenceId: 'occurrence-42',
            contributionKind: 'surfacePlacement' as const, binding, target: binding.target,
            renderer: { kind: 'declarative' as const, contributionId: 'native' }, executionOrigin,
            runtime: { resourceCapability: { readable: true, dynamic: true } },
            display: { title: localId, counts: { resourceId: RESOURCE_ID, items: [{ field: 'running', label: 'Running' }, { field: 'failed', label: 'Failed' }] } },
            availability: { state: 'available' as const, reason: 'available', diagnostics: [] }, headerActions: [] };
    });
    const pages = resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'checkout-a', serverId: account.lifetime.scope.serverId },
        placements, policyContext: context.policyContext });
    const ids = pages.filter(page => page.kind === 'plugin').map(page => page.id);
    const view = (orderedIds: readonly string[], catalogPages = pages) => <ProjectPageChromeCounts pages={catalogPages} context={context}
        projection={projection} authority={account.lifetime} preferences={{ orderedIds, placements: {} }}>{() => null}</ProjectPageChromeCounts>;
    const screen = await renderScreen(view(ids));
    try {
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(2));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(2);
        await screen.update(view([...ids].reverse()));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(2);
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(2);
        expect(machineResourceRpc.close).not.toHaveBeenCalled();
        const earlierBinding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'a-builds', rendererId: 'native',
            container: 'appPage', target: { kind: 'project' } })!;
        const earlier = { ...placements[0]!, id: `surfacePlacement:${pluginId}:a-builds`, descriptorId: 'a-builds',
            binding: earlierBinding, target: earlierBinding.target, display: { ...placements[0]!.display, title: 'A Builds' } };
        const expanded = resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'checkout-a', serverId: account.lifetime.scope.serverId },
            placements: [earlier, ...placements], policyContext: context.policyContext, baseline: pages });
        await screen.update(view(ids, expanded));
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(3));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(3);
        expect(machineResourceRpc.close).not.toHaveBeenCalled();
        await screen.update(view(ids));
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(3);
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(3);
    } finally { await screen.unmount(); }
});

it('projects ordered labelled counts atomically with one read/watch and stable unchanged values', async () => {
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const account = await createAccountLifetime({ accountId: 'account-a' });
    let payload: unknown = { running: 2, failed: 1 };
    let revision = 0;
    installLiveResourceRpc({ read: () => {
        const marker = 'abcdef01'[revision]!;
        return { ...resourceResponse(marker), result: { ...resourceResponse(marker).result,
            bytesBase64: Buffer.from(JSON.stringify(payload)).toString('base64') } };
    } });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId,
            resourceKind: 'config', contentType: 'application/json', scope: 'session', occurrenceId: 'occurrence-42' } });
    const destination = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'builds', rendererId: 'native',
        container: 'rightSidebarTab', target: { kind: 'session' } })!;
    const [tab] = resolveRightSidebarPluginTabs({ scope: 'session', placements: [{
        id: `surfacePlacement:${pluginId}:builds`, descriptorId: 'builds', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Builds' }, availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    }] });
    const descriptor = { tab: { ...tab!, counts: { resourceId: RESOURCE_ID,
        items: [{ field: 'running', label: 'Running' }, { field: 'failed', label: 'Failed' }] } },
        runtime: { pluginUiProjection: projection, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            accountLifetime: account.lifetime, interactionEnabled: true }, sessionId: 'session-1' };
    type CountItem = Readonly<{ field: string; label: string; count: number | null }>;
    let shown: readonly CountItem[] | undefined;
    let renders = 0;
    let content: boolean | null = null;
    let contentRenders = 0;
    const view = (placement: 'pinned' | 'overflow') => <PluginContextualResourceStoreProvider>
        <PluginRightSidebarCountState descriptor={descriptor}>{(scalar, items) => {
            expect(scalar).toBeNull(); shown = items; renders += 1; return null;
        }}</PluginRightSidebarCountState>
        <PluginRightSidebarCountState descriptor={descriptor} select={(_scalar, items) => items}>
            {() => null}
        </PluginRightSidebarCountState>
        <PluginRightSidebarCountState descriptor={descriptor} select={pluginRightSidebarCountHasContent}>
            {value => { content = value; contentRenders += 1; return null; }}
        </PluginRightSidebarCountState>
        <RightSidebarActionRail surfaceId="sessionRail" testIDPrefix="pair-rail" actions={[{ id: 'builds', label: 'Builds', icon: 'folder',
            active: false, defaultPlacement: placement, pluginCount: descriptor, onPress() {} }]} />
    </PluginContextualResourceStoreProvider>;
    const screen = await renderScreen(view('pinned'));
    const expected = (running: number | null, failed: number | null) => [
        { field: 'running', label: 'Running', count: running }, { field: 'failed', label: 'Failed', count: failed },
    ];
    const refresh = async (next: unknown) => {
        payload = next; revision += 1;
        const lease = acquirePluginContextualResourceStore(binding(account.lifetime))!;
        try { await act(async () => { await lease.store.getEntry(RESOURCE_ID).refresh(); }); }
        finally { lease.dispose(); }
    };
    try {
        await vi.waitFor(() => expect(shown).toEqual(expected(2, 1)));
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(content).toBe(true);
        expect(screen.findByTestId('pair-rail:builds')?.props.accessibilityLabel).toContain('Running 2');
        expect(screen.findByTestId('pair-rail:builds')?.props.accessibilityLabel).toContain('Failed 1');
        await screen.update(view('overflow'));
        const menu = screen.tree.findByType(DropdownMenu);
        expect(menu.props.items.find((item: { id: string }) => item.id === 'builds').subtitle).toBe('Running 2 · Failed 1');
        expect(screen.findByTestId('pair-rail:more')?.props.accessibilityLabel).toContain('Running 2 · Failed 1');
        const baseline = shown;
        const before = renders;
        const contentBefore = contentRenders;
        await refresh({ running: 2, failed: 1 });
        expect(shown).toBe(baseline);
        expect(renders).toBe(before);
        await refresh({ running: 3, failed: 1 });
        await vi.waitFor(() => expect(shown).toEqual(expected(3, 1)));
        expect(shown?.[1]).toBe(baseline?.[1]);
        expect(contentRenders).toBe(contentBefore);
        for (const invalid of [{ running: 4 }, { running: 4, failed: -1 }, { running: 4, failed: 0, label: 'Injected' }]) {
            await refresh(invalid);
            await vi.waitFor(() => expect(shown).toEqual(expected(null, null)));
            expect(content).toBeNull();
        }
        await refresh({ running: 0, failed: 0 });
        await vi.waitFor(() => expect(shown).toEqual(expected(0, 0)));
        expect(content).toBe(false);
        // Zero counts say nothing: the overflow row carries no subtitle, as the tab label carries no count.
        expect(screen.tree.findByType(DropdownMenu).props.items.find((item: { id: string }) => item.id === 'builds').subtitle)
            .toBeUndefined();
        await refresh({ running: null, failed: 1 });
        await vi.waitFor(() => expect(shown).toEqual(expected(null, 1)));
        expect(content).toBe(true);
        expect(screen.tree.findByType(DropdownMenu).props.items.find((item: { id: string }) => item.id === 'builds').subtitle)
            .toBe('Failed 1');
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); }
    await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
});

it('reads unopened Project and unioned App surface counts using the pane context, and global counts without borrowing the containing Session', async () => {
    const account = await createAccountLifetime({ accountId: 'account-a' });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const snapshot = { hostingProvider: null, branch: { head: 'feature/ci', upstream: null, ahead: 0, behind: 0, detached: false } };
    const project = readPluginProjectTarget(readProjectWidgetAreaContextV1({ serverId: account.lifetime.scope.serverId, activeCheckout: {
        id: 'checkout-a', projectKey: 'project-a', serverId: account.lifetime.scope.serverId, machineId: 'machine-1', rootPath: '/repo', createdAtMs: 1,
    }, snapshot, authority: account.lifetime }).target!);
    for (const [targetKind, scope] of [['project', 'surface'], ['app', 'surface'], ['session', 'global']] as const) {
        installLiveResourceRpc({ read: () => ({ ...resourceResponse('a'), result: { ...resourceResponse('a').result,
            bytesBase64: Buffer.from('{"count":1}').toString('base64') } }) });
        const base = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
            { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId, resourceKind: 'config', contentType: 'application/json', scope, occurrenceId: 'occurrence-42' } });
        const destination = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'issues', rendererId: 'native',
            container: 'rightSidebarTab', target: { kind: targetKind } })!;
        const placement: PluginUiPhysicalSurfacePlacementProjection = {
            id: `surfacePlacement:${pluginId}:issues`, descriptorId: 'issues', pluginId, occurrenceId: 'occurrence-42',
            contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
            renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
            runtime: { resourceCapability: { readable: true, dynamic: true } },
            display: { title: 'Issues', defaultPlacement: 'auto', countResourceId: RESOURCE_ID },
            availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
        };
        const model = { ...base, surfacePlacementsById: { [placement.id]: placement } };
        const projected = unionPluginUiProjections([{ machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            projection: model, phase: 'current', interactionEnabled: true }], new Map([[pluginId, executionOrigin]]));
        const projection = projected.pluginUiProjection;
        if (!projection) throw new Error('Expected the admitted plugin projection');
        const [tab] = resolveRightSidebarPluginTabs({ scope: targetKind, placements: selectPluginRightSidebarTabPlacements(projection, targetKind) });
        let shown: number | null = null;
        const descriptor = { tab: tab!, runtime: { pluginUiProjection: model, machineId: targetKind === 'app' ? 'containing-machine' : 'machine-1',
            serverId: account.lifetime.scope.serverId, accountLifetime: account.lifetime, interactionEnabled: true },
            projectId: 'checkout-a', sessionId: 'containing-session', ...(targetKind === 'project' ? { target: project } : {}) };
        const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{ ...projected,
            pluginBrowserProjection: null, platform: 'web', accountLifetime: account.lifetime, clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables() {}, reloadConnectedAccountProjection() {} }}>
            <PluginContextualResourceStoreProvider><PluginRightSidebarCountState descriptor={descriptor}>{value => { shown = value; return null; }}</PluginRightSidebarCountState></PluginContextualResourceStoreProvider>
        </AppShellPluginUiProjectionValueProvider>);
        try {
            await vi.waitFor(() => expect(shown).toBe(1));
            expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
            expect(machineResourceRpc.read.mock.calls[0]![0]).toBe('machine-1');
            expect(machineResourceRpc.read.mock.calls[0]![1].context).toEqual(scope === 'global' ? { kind: 'global' }
                : resolvePluginSidebarResourceContext({ binding: destination, ...(targetKind === 'project' ? { target: project } : {}), sessionId: 'containing-session' }));
            if (targetKind === 'project') expect(machineResourceRpc.read.mock.calls[0]![1].context.target).toEqual(project);
        } finally { await screen.unmount(); }
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
    }
});

it('reads only the exact count declaration on unrelated committed App publications', async () => {
    const account = await createAccountLifetime({ accountId: 'account-a' });
    installLiveResourceRpc({ read: () => ({ ...resourceResponse('a'), result: { ...resourceResponse('a').result,
        bytesBase64: Buffer.from('{"count":2}').toString('base64') } }) });
    const pluginId = 'acme.composer';
    const key = buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID });
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const base = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [key]: { id: RESOURCE_ID, pluginId, resourceKind: 'config', contentType: 'application/json', scope: 'global', occurrenceId: 'occurrence-42' } });
    const destination = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'issues', rendererId: 'native',
        container: 'rightSidebarTab', target: { kind: 'app' } })!;
    const placement: PluginUiPhysicalSurfacePlacementProjection = {
        id: `surfacePlacement:${pluginId}:issues`, descriptorId: 'issues', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Issues', defaultPlacement: 'auto', countResourceId: RESOURCE_ID },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    };
    const projected = unionPluginUiProjections([{ machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
        projection: { ...base, surfacePlacementsById: { [placement.id]: placement } }, phase: 'current', interactionEnabled: true }],
    new Map([[pluginId, executionOrigin]]));
    const admittedProjection = projected.pluginUiProjection;
    if (!admittedProjection) throw new Error('Expected the admitted plugin projection');
    const [tab] = resolveRightSidebarPluginTabs({ scope: 'app', placements: selectPluginRightSidebarTabPlacements(admittedProjection, 'app') });
    const descriptor = { tab: tab!, runtime: { pluginUiProjection: admittedProjection, machineId: 'machine-1',
        serverId: account.lifetime.scope.serverId, accountLifetime: account.lifetime, interactionEnabled: true } };
    let renders = 0;
    let shown: number | null = null;
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{ ...projected,
        pluginBrowserProjection: null, platform: 'web', accountLifetime: account.lifetime, clientExecutableActivation: { status: 'ready' },
        reloadClientExecutables() {}, reloadConnectedAccountProjection() {} }}>
        <PluginContextualResourceStoreProvider><PluginRightSidebarCountState descriptor={descriptor}>{count => { renders += 1; shown = count; return null; }}</PluginRightSidebarCountState></PluginContextualResourceStoreProvider>
    </AppShellPluginUiProjectionValueProvider>);
    let withdraw: (() => void) | undefined;
    try {
        await vi.waitFor(() => expect(shown).toBe(2));
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        const before = renders;
        let enumerations = 0;
        let exactReads = 0;
        let unrelatedReads = 0;
        const declaration = admittedProjection.resourcesById[key]!;
        const rows: Record<string, PluginUiResourceProjection> = { [key]: declaration };
        for (let index = 0; index < 1_000; index += 1) {
            const id = `unrelated-${index}`;
            rows[buildQualifiedPluginContributionKey({ pluginId, localId: id })] = { ...declaration, id };
        }
        for (let revision = 1; revision <= 3; revision += 1) {
            const unrelatedKey = buildQualifiedPluginContributionKey({ pluginId, localId: 'unrelated-0' });
            // Input observation only: exercise the real committed selector, not a replacement lookup.
            const resources = new Proxy({ ...rows, [unrelatedKey]: { ...rows[unrelatedKey]!, digest: `sha256:${String(revision).repeat(64)}` } }, {
                ownKeys(target) { enumerations += 1; return Reflect.ownKeys(target); },
                get(target, property, receiver) {
                    if (typeof property === 'string') { if (property === key) exactReads += 1; else unrelatedReads += 1; }
                    return Reflect.get(target, property, receiver);
                },
            });
            const projection: PluginUiProjectionModel = { ...admittedProjection, generation: revision, resourcesById: resources };
            await act(async () => { withdraw = publishCommittedAppShellPluginUiProjection(() => projection); });
        }
        expect(enumerations).toBe(0);
        expect(unrelatedReads).toBe(0);
        expect(exactReads).toBe(3);
        expect(renders).toBe(before);
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); withdraw?.(); }
});

it('drives unopened static-renderer sidebar content and numeric leaves from one declared Resource lifecycle', async () => {
    const placementOwner = await import('@/sync/domains/settings/navigationPlacement');
    // Observe the real layout owner, without replacing its implementation.
    const placementComputations = vi.spyOn(placementOwner, 'resolveNavigationPlacements');
    const account = await createAccountLifetime({ accountId: 'account-a' });
    let count: number | null = null;
    let revision = 0;
    let invalidate: () => void = () => { throw new Error('Expected a live watch'); };
    installLiveResourceRpc({ read: () => {
        const marker = String.fromCharCode(97 + revision);
        return { ...resourceResponse(marker), result: { ...resourceResponse(marker).result,
            bytesBase64: Buffer.from(`${JSON.stringify({ count })}${' '.repeat(revision)}`).toString('base64') } };
    }, onNext: options => new Promise(resolve => {
        invalidate = () => resolve(invalidatedResponse(options.subscriptionId, String.fromCharCode(97 + revision)));
        options.signal.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
    }) });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId, resourceKind: 'config', contentType: 'application/json', scope: 'session', occurrenceId: 'occurrence-42' } });
    const destination = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'issues', rendererId: 'native',
        container: 'rightSidebarTab', target: { kind: 'session' } })!;
    const [tab] = resolveRightSidebarPluginTabs({ scope: 'session', placements: [{
        id: `surfacePlacement:${pluginId}:issues`, descriptorId: 'issues', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Issues', defaultPlacement: 'auto', countResourceId: RESOURCE_ID, badge: { label: 'Preview' } },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    }] });
    const descriptor = { tab: tab!, runtime: { pluginUiProjection: projection, machineId: 'machine-1',
        serverId: account.lifetime.scope.serverId, accountLifetime: account.lifetime, interactionEnabled: true }, sessionId: 'session-1' };
    let shownCount: number | null = null;
    let content: boolean | null = null;
    let layouts = 0;
    let numericComputations = 0;
    let renderPreview: ((preferences: NavigationPlacementPreferences) => React.ReactNode) | undefined;
    const modal = vi.spyOn(Modal, 'show').mockImplementation(config => {
        // Presentation is the boundary; the captured preview uses the real rail controls.
        renderPreview = (config.props as { renderPreview?: typeof renderPreview }).renderPreview;
        return 'count-preview';
    });
    const screen = await renderScreen(<PluginContextualResourceStoreProvider>
        <PluginRightSidebarCountState descriptor={descriptor}>{value => { numericComputations += 1; shownCount = value; return <Text>{String(value)}</Text>; }}</PluginRightSidebarCountState>
        <PluginRightSidebarCountState descriptor={descriptor} select={value => value === null ? null : value > 0}>
            {value => { layouts += 1; content = value; return <Text>{String(value)}</Text>; }}
        </PluginRightSidebarCountState>
        <RightSidebarActionRail surfaceId="workspaceRail" testIDPrefix="count-rail" actions={[
            { id: tab!.id, label: 'Issues', icon: 'folder', active: false, defaultPlacement: 'overflow',
                pluginCount: descriptor, onPress: () => { throw new Error('Preview must not launch a pane'); } },
        ]} />
    </PluginContextualResourceStoreProvider>);
    try {
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        for (const nextCount of [0, 3, 3, 8, 0]) {
            const previousLayouts = layouts;
            const previousNumericComputations = numericComputations;
            const previousPlacementComputations = placementComputations.mock.calls.length;
            const previousCount = shownCount;
            count = nextCount; revision += 1;
            await act(async () => invalidate());
            const lease = acquirePluginContextualResourceStore(binding(account.lifetime))!;
            try {
                await vi.waitFor(() => expect(lease.store.getEntry(RESOURCE_ID).getSnapshot().digest)
                    .toBe(`sha256:${String.fromCharCode(97 + revision).repeat(64)}`));
            } finally { lease.dispose(); }
            await vi.waitFor(() => expect(shownCount).toBe(nextCount));
            expect(content).toBe(nextCount > 0);
            expect(screen.findByTestId('count-rail:more')!.props.accessibilityLabel).toBe(nextCount > 0 ? `${t('common.more')} ${nextCount}` : t('common.more'));
            if (nextCount === 8 || nextCount === previousCount) {
                expect(layouts).toBe(previousLayouts);
                expect(placementComputations).toHaveBeenCalledTimes(previousPlacementComputations);
            }
            if (nextCount === previousCount) expect(numericComputations).toBe(previousNumericComputations);
            if (nextCount === 3) {
                await act(async () => screen.findByTestId('count-rail:more')!.props.onLongPress());
                await vi.waitFor(() => expect(renderPreview).toBeTypeOf('function'));
            }
        }
        const entry = acquirePluginContextualResourceStore(binding(account.lifetime))!;
        try {
            const snapshot = entry.store.getEntry(RESOURCE_ID).getSnapshot();
            expect(readPluginRightSidebarCount({ ...snapshot, error: { code: 'plugin_resource_access_denied', message: 'Denied' } })).toBeNull();
            expect(readPluginRightSidebarCount({ ...snapshot, value: snapshot.value ? { ...snapshot.value,
                bytes: new TextEncoder().encode('{"count":-1}') } : undefined })).toBeNull();
        } finally { entry.dispose(); }
    } finally { await screen.unmount(); modal.mockRestore(); placementComputations.mockRestore(); }
    await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
    const reads = machineResourceRpc.read.mock.calls.length;
    const watches = machineResourceRpc.open.mock.calls.length;
    const preview = await renderScreen(<>{renderPreview!({ orderedIds: [], placements: { [tab!.id]: 'pinned' } })}</>);
    try {
        expect(preview.findByTestId('count-rail:more')).toBeNull();
        await act(async () => preview.findByTestId(`count-rail:${tab!.id}`)!.props.onPress());
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(reads);
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(watches);
    } finally { await preview.unmount(); }
});

it('withdraws a hidden automatic rail count immediately without retaining Resource demand in an exit ghost', async () => {
    const account = await createAccountLifetime({ accountId: 'account-a' });
    const { nextSignals } = installLiveResourceRpc({ read: () => ({ ...resourceResponse('a'), result: { ...resourceResponse('a').result,
        bytesBase64: Buffer.from('{"count":2}').toString('base64') } }) });
    const pluginId = 'acme.composer';
    const executionOrigin = widgetExecutionOrigin(pluginId, 'machine-1');
    const projection = widgetProjectionOf([], { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Counts'), occurrenceId: 'occurrence-42', executionOrigin } },
        { [buildQualifiedPluginContributionKey({ pluginId, localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId,
            resourceKind: 'config', contentType: 'application/json', scope: 'session', occurrenceId: 'occurrence-42' } });
    const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'issues', rendererId: 'native',
        container: 'rightSidebarTab', target: { kind: 'session' } })!;
    const [tab] = resolveRightSidebarPluginTabs({ scope: 'session', placements: [{
        id: `surfacePlacement:${pluginId}:issues`, descriptorId: 'issues', pluginId, occurrenceId: 'occurrence-42',
        contributionKind: 'surfacePlacement', binding, target: binding.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, executionOrigin,
        runtime: { resourceCapability: { readable: true, dynamic: true } },
        display: { title: 'Issues', defaultPlacement: 'auto', countResourceId: RESOURCE_ID },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    }] });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const prior = storage.getState().localSettings.navigationSurfacePlacementsV1;
    storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { ...prior, sessionRail: { orderedIds: [], placements: {} } } }, { persist: false });
    const screen = await renderScreen(<RightSidebarActionRail surfaceId="sessionRail" testIDPrefix="hidden-count" actions={[{
        id: tab!.id, label: 'Issues', icon: 'folder', active: false, defaultPlacement: 'auto',
        pluginCount: { tab: tab!, runtime: { pluginUiProjection: projection, machineId: 'machine-1',
            serverId: account.lifetime.scope.serverId, accountLifetime: account.lifetime, interactionEnabled: true }, sessionId: 'session-1' },
        onPress() {},
    }]} />);
    try {
        await vi.waitFor(() => expect(screen.findByTestId(`hidden-count:${tab!.id}:badge`)).not.toBeNull());
        await vi.waitFor(() => expect(machineResourceRpc.open).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(nextSignals).toHaveLength(1));
        await act(async () => storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: { ...prior,
            sessionRail: { orderedIds: [], placements: { [tab!.id]: 'hidden' } } } }, { persist: false }));
        await vi.waitFor(() => expect(machineResourceRpc.close).toHaveBeenCalledTimes(1));
        expect(nextSignals.every(signal => signal.aborted)).toBe(true);
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId(`hidden-count:leaving:${tab!.id}`)).toBeNull();
    } finally {
        await screen.unmount();
        storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: prior }, { persist: false });
    }
});

function resourceResponse(marker: string) {
    return {
        supported: true as const,
        result: {
            ok: true as const,
            resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
            kind: 'config' as const,
            contentType: 'application/json',
            digest: `sha256:${marker.repeat(64)}`,
            bytesBase64: 'MQ==',
        },
    };
}

function watchOpenResponse(subscriptionId: string, marker: string) {
    return {
        supported: true as const,
        result: {
            ok: true as const,
            subscriptionId,
            digest: `sha256:${marker.repeat(64)}`,
        },
    };
}

function invalidatedResponse(subscriptionId: string, marker: string) {
    return {
        supported: true as const,
        result: {
            ok: true as const,
            status: 'event' as const,
            event: {
                version: 1 as const,
                subscriptionId,
                kind: 'invalidated' as const,
                digest: `sha256:${marker.repeat(64)}`,
            },
        },
    };
}

async function createAccountLifetime(input: Readonly<{
    accountId: string;
}>): Promise<Readonly<{
    lifetime: AccountLifetime;
    http: ReturnType<typeof createHomeHubArtifactHttpBoundary>;
    retire(): void;
}>> {
    await import('@/sync/syncEngine');
    const http = createHomeHubArtifactHttpBoundary(input.accountId);
    connections.push(await restoreServerAccountForTest({ serverUrl: 'http://contextual-resource.test',
        accountId: input.accountId, request: http.request }));
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected real captured Account lifetime');
    return Object.freeze({
        lifetime,
        http,
        retire: retireActiveServerAccountScopeLifetime,
    });
}

function binding(
    accountLifetime: AccountLifetime,
    expectedCallerOccurrenceId = 'occurrence-42',
): PluginContextualResourceBinding {
    return Object.freeze({
        accountLifetime,
        pluginId: 'acme.composer',
        machineId: 'machine-1',
        serverId: accountLifetime.scope.serverId,
        expectedCallerOccurrenceId,
        context: Object.freeze({ kind: 'session' as const, sessionId: 'session-1' }),
    });
}

it('derives Machine readiness from the referenced Resource declaration', async () => {
    const account = await createAccountLifetime({ accountId: 'account-resource-placement' });
    const exact = binding(account.lifetime);
    const store = createPluginDeclaredResourceStore({ ...exact, machineId: null, resourceDeclarationsComplete: true,
        resourcesById: { portable: { id: 'portable', pluginId: exact.pluginId, resourceKind: 'config', scope: 'global',
            execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } } },
        daemon: { id: 'daemon', pluginId: exact.pluginId, resourceKind: 'config', scope: 'global' } } })!;
    expect(store.requiresMachine?.('portable')).toBe(false);
    expect(store.requiresMachine?.({ pluginId: exact.pluginId, localId: 'portable' })).toBe(false);
    expect(store.requiresMachine?.('daemon')).toBe(true);
    expect(store.requiresMachine?.({ pluginId: 'another.plugin', localId: 'portable' })).toBe(true);
    expect(store.getEntry('daemon').getSnapshot().error?.code).toBe('plugin_resource_transport_unavailable');
    store.dispose();
});

it('fails factory-backed Resource admission explicitly in an unsupported Account placement', async () => {
    let directReads = 0;
    const harness = await createPortableAccountResourceHarness({
        read() { directReads++; return '{}'; }, observe: () => ({ dispose() {} }),
        createProducer() { throw new Error('Daemon producer must not start in Account placement'); },
    });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    try {
        const snapshot = await store.getEntry('status').refresh();
        expect(snapshot.error?.code).toBe('plugin_resource_producer_placement_unavailable');
        expect(snapshot.value).toBeUndefined();
        expect(directReads).toBe(0);
    } finally { store.dispose(); await harness.dispose(); }
});

async function createPortableAccountResourceHarness(runtime?: PluginDynamicResourceRuntime,
    dependencies: Readonly<Record<string, PluginDynamicResourceRuntime>> = {}, scope: 'global' | 'session' | 'surface' = 'session',
    named: Readonly<{ pluginId?: string; resourceId?: string; activation?: 'deferred' }> = {}) {
    const account = await createAccountLifetime({ accountId: 'portable-resource-account' });
    const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const pluginId = named.pluginId ?? 'acme.portable-resource';
    const resourceId = named.resourceId ?? 'status';
    const hostAccountOrigin = { ...account.lifetime.scope, custodyId: 'portable-resource-custody',
        sourceCustody: { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'source_declaration' as const, packageName: '@acme/portable-resource' } } };
    const target = { realm: 'account' as const, artifactId: 'portable-resource', exportName: 'activate', platform: 'web' as const };
    const declaration = { pluginId, id: resourceId, source: 'dynamic' as const, resourceKind: 'config' as const,
        scope, contentType: 'application/json', occurrenceId: hostAccountOrigin.custodyId,
        execution: { target: 'account' as const, account: { artifactId: target.artifactId, exportName: target.exportName } }, hostAccountOrigin };
    const declarations = [declaration, ...Object.keys(dependencies).map(id => ({ ...declaration, id }))];
    const resourcesById = Object.fromEntries(declarations.map(resource => [`${pluginId}/${resource.id}`, resource]));
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById };
    // The app's own readiness fact: activation is establishing until every target settled.
    let activationStatus: 'establishing' | 'ready' = named.activation === 'deferred' ? 'establishing' : 'ready';
    const admissionListeners = new Set<() => void>();
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, {
            read: () => ({ projection, platform: 'web' as const, activation: { status: activationStatus }, accountLifetime: account.lifetime }),
            subscribe(listener) { admissionListeners.add(listener); return () => { admissionListeners.delete(listener); }; },
        });
    const cache = createPluginReactNativeBundleCache();
    const identity = { pluginId, contributionId: `resources/${resourceId}`, artifactId: target.artifactId,
        artifactDigest: `sha256:${'a'.repeat(64)}` as const, platform: 'web' as const };
    cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new TextEncoder().encode(
        "exports.activate = function(api) { let reads = 0; api.resources.registerDynamicResource('status', {read(options) { return JSON.stringify({sessionId: options.context.sessionId, reads: ++reads}); }, observe() { return {dispose() {}}; }}); };",
    ) });
    const composition = getInstalledPluginUiClientExecutableComposition();
    let activationEntered = false;
    let activationError: unknown;
    const reconcile = async (refuse = false) => {
        const reconciled = await composition.reconcile([{ pluginId, contributes: { resources: declarations }, target,
            executionOrigin: null, occurrenceId: hostAccountOrigin.custodyId, pluginVersion: '1.0.0', accountLifetime: account.lifetime,
            hostUiApiRange: '^1.0.0', cache, identity, moduleReference: { exportName: 'activate' },
            // Executable module loading is the genuine boundary. The registered
            // runtime, Account custody and Resource store below stay real.
            backend: runtime ? { backendId: 'commonJs', available: true, diagnostics: [],
                loadInstalledBundle: async () => (api: PluginAccountApi) => {
                    activationEntered = true;
                    if (refuse) throw new Error('fixture refuses activation');
                    try {
                        api.resources.registerDynamicResource(resourceId, runtime);
                        for (const [id, dependency] of Object.entries(dependencies)) api.resources.registerDynamicResource(id, dependency);
                    } catch (error) { activationError = error; throw error; }
                } }
                : createPluginUiCommonJsLoaderBackend(),
            authority: { kind: 'account', ...account.lifetime.scope, custodyId: hostAccountOrigin.custodyId },
            isCurrent: account.lifetime.isCurrent }]);
        activationStatus = 'ready';
        for (const listener of [...admissionListeners]) listener();
        if (refuse) return;
        expect(reconciled, JSON.stringify({ results: reconciled.map(row => row.result), activationEntered,
            activationError: activationError instanceof Error ? { name: activationError.name, message: activationError.message, stack: activationError.stack }
                : activationError ?? null })).toMatchObject([{ result: { ok: true } }]);
    };
    try {
        if (named.activation !== 'deferred') await reconcile();
        const input = { accountLifetime: account.lifetime, pluginId, machineId: null, serverId: account.lifetime.scope.serverId,
            expectedCallerOccurrenceId: hostAccountOrigin.custodyId, resourcesById, resourceDeclarationsComplete: true, sessionId: 'session-portable' };
        return { account, input, composition, pluginId, reconcile,
            async dispose() { unpublish(); await composition.invalidatePlugin(pluginId); } };
    } catch (error) { unpublish(); await composition.invalidatePlugin(pluginId); throw error; }
}

it.each(['activates', 'is refused'] as const)('holds an Account Resource opened before its plugin %s, without a failure the person must retry', async (outcome) => {
    const harness = await createPortableAccountResourceHarness({
        read: () => JSON.stringify({ reads: 1 }), observe: () => ({ dispose() {} }),
    }, {}, 'session', { activation: 'deferred' });
    const store = createPluginDeclaredResourceStore(harness.input);
    const errors: unknown[] = [];
    const entry = store!.getEntry('status');
    const release = entry.subscribe(() => { const { error } = entry.getSnapshot(); if (error) errors.push(error); }, true);
    try {
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(entry.getSnapshot()).toMatchObject({ pending: 'initial' });
        expect(errors).toEqual([]);
        await harness.reconcile(outcome === 'is refused');
        if (outcome === 'activates') {
            await vi.waitFor(() => expect(entry.getSnapshot().value).toBeDefined());
            expect(errors).toEqual([]);
        } else {
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ pending: 'idle',
                error: { code: 'plugin_resource_unavailable', diagnostics: ['activation_failed'] } }));
        }
    } finally { release(); store!.dispose(); await harness.dispose(); }
});

it.each(['retained sample', 'offline collector'] as const)('offers the latest Account issue on the Telemetry tab (%s)', async (scenario) => {
    const { TELEMETRY_LAST_ISSUE_SEEN_FACT_ID, TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID, TELEMETRY_OPEN_ISSUES_FIELD } =
        await import('@happier-dev/plugins-telemetry/capture-views');
    const { buildTriageEntryRouteSegmentV1 } = await import('@happier-dev/triage-protocol/v1');
    const entry = buildTriageEntryRouteSegmentV1({ source: { pluginId: 'happier.telemetry', localId: 'exceptions' },
        kindId: 'exception', collisionScope: 'account:self', entryId: 'checkout-failure' });
    const harness = await createPortableAccountResourceHarness({
        read({ context }) {
            const input = context.kind === 'surface' ? PluginServiceListFieldResourceInputV1Schema.parse(context.launchInput) : null;
            return JSON.stringify({ items: (input?.environmentIds ?? []).map(environmentId => ({ environmentId, value: null, facts: {
                [TELEMETRY_OPEN_ISSUES_FIELD.id]: { value: 1 }, [TELEMETRY_LAST_ISSUE_SEEN_FACT_ID]: { value: 1_795_900_000_000 },
                [TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID]: { value: entry } } })) });
        },
        observe() { return { dispose() {} }; },
    }, {}, 'surface', { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, resourceId: TELEMETRY_OPEN_ISSUES_FIELD.source.resource });
    const lifetime = harness.account.lifetime;
    // The Account-executed Resource binds only for an enabled installed package, as the App's committed projection carries it.
    const manifest = PluginManifestV2Schema.parse(definePlugin({ id: harness.pluginId, version: '1.0.0' }).manifest);
    const projection = { ...normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined,
        widgetInstalledPackage(harness.pluginId, 'Telemetry')), resourcesById: harness.input.resourcesById };
    let surface = <TelemetryExceptionSummary active environmentId="env-billing" lifetime={lifetime} retainedLastSeen={1_795_800_000_000} />;
    if (scenario === 'offline collector') {
        const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const { TelemetryCaptureFixtureProvider } = await import('@/dev/testkit/fixtures/telemetryCaptureFixtures');
        const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ id: 'env-billing' }) });
        surface = <TelemetryCaptureFixtureProvider invoke={async () => {
            throw Object.assign(new Error('machine_offline'), { code: 'machine_offline' });
        }}>
            <DeploymentTelemetryPanel active lifetime={lifetime} environmentName="Billing" onChanged={() => {}}
                detail={{ ...detail, environment: { ...detail.environment, telemetryMachineId: 'offline-collector' },
                    content: { ...detail.content, telemetry: { metrics: false, appLlmCost: false, exceptions: true } } }} />
        </TelemetryCaptureFixtureProvider>;
    }
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const mountedSurface = () => <AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: projection, accountLifetime: lifetime,
        pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, serverId: lifetime.scope.serverId, machineId: null,
        platform: 'web', clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}>
        {surface}
    </AppShellPluginUiProjectionValueProvider>;
    const screen = await renderScreen(mountedSurface());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('project-deployments.telemetry.exceptions.open-triage')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('deploymentTelemetry.exceptionSummary.openCount', { count: 1 }));
        if (scenario === 'retained sample') {
            const decodes = vi.spyOn(TextDecoder.prototype, 'decode');
            try {
                const retainedLastSeen = 1_796_000_000_000;
                surface = <TelemetryExceptionSummary active environmentId="env-billing" lifetime={lifetime} retainedLastSeen={retainedLastSeen} />;
                await screen.update(mountedSurface());
                expect(screen.getTextContent()).toContain(t('deploymentTelemetry.exceptionSummary.openCount', { count: 1 }));
                expect(decodes.mock.results.filter(result => typeof result.value === 'string' && result.value.includes(entry))).toHaveLength(0);
            } finally { decodes.mockRestore(); }
        }
    } finally { await screen.unmount(); unpublish(); await harness.dispose(); }
});

it('correlates a mounted Session Resource refusal when its committed Account declaration disappears', async () => {
    const harness = await createPortableAccountResourceHarness();
    const store = createPluginDeclaredResourceStore(harness.input)!;
    let unpublish: (() => void) | undefined;
    try {
        const mounted = store.getEntry('status');
        expect((await mounted.refresh()).value).toBeDefined();

        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        unpublish = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION);
        const lookup = store.getEntry('status');
        const missing = await lookup.refresh();
        expect(missing).toMatchObject({ error: { code: 'plugin_resource_not_found',
            details: { requestId: expect.any(String) } } });
        expect(missing.value).toBeUndefined();
        expect(lookup.getSnapshot()).toBe(missing);

        const withdrawn = mounted.getSnapshot();
        expect(withdrawn).toMatchObject({ error: { code: 'plugin_resource_not_found',
            details: { requestId: expect.any(String) } } });
        expect(withdrawn.value).toBeUndefined();
        expect(await mounted.refresh()).toBe(withdrawn);
        expect(withdrawn.error?.details).not.toEqual(missing.error?.details);
        const requestSurface = { pluginId: harness.pluginId, contributionId: 'widget', surfaceId: 'refused-resource',
            sessionId: 'session-portable', placement: 'sessionPane' as const, platform: 'ios' as const,
            channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, resource: {
            machineId: null, expectedCallerOccurrenceId: harness.input.expectedCallerOccurrenceId, store,
        } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                destination: { pluginId: harness.pluginId, localId: 'widget' }, container: 'rightPane' },
                target: { kind: 'session', sessionId: 'session-portable' } }),
            requestSurface, handleRequest: host.handleRequest, installedMethods: host.installedMethods,
        });
        try {
            await expect(adapter.api.readResource('status')).rejects.toMatchObject({ code: 'plugin_resource_not_found',
                details: missing.error?.details });
        } finally { adapter.dispose(); }
    } finally { unpublish?.(); store.dispose(); await harness.dispose(); }
});

it('reads a global Account Resource on an app surface when its complete namespace also contains static assets', async () => {
    const harness = await createPortableAccountResourceHarness({
        read: options => JSON.stringify({ context: options.context.kind }),
        observe: () => ({ dispose() {} }),
    }, {}, 'global');
    // Channels publishes global management Resources alongside brand/i18n
    // assets, which have no dynamic context scope (src/manifest.ts).
    const resourcesById = { ...harness.input.resourcesById,
        brand: { id: 'brand-icon', pluginId: harness.pluginId, resourceKind: 'asset' as const,
            path: 'assets/brand.png', contentType: 'image/png' } };
    const projection = widgetProjectionOf([], {}, resourcesById);
    let resourceDeclarations: PluginUiProjectionModel['resourcesById'] | undefined;
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: harness.pluginId, contributionId: 'settings', surfaceId: 'settings-native',
        placement: 'appSurface', platform: 'web', rendererKind: 'reactNative', channel: 'internal', resourceScope: [],
        accountLifetime: harness.account.lifetime, machineId: 'machine-1', serverId: harness.input.serverId,
        occurrenceId: harness.input.expectedCallerOccurrenceId,
        resourceCapability: { readable: true, dynamic: true },
        resourceContext: { kind: 'surface', mountInstanceKey: 'settings', launchInput: null, target: { kind: 'app' } },
        pluginUiProjection: projection,
        readActionInputFacts: () => ({ pluginUiProjection: projection, resourceDeclarations }),
        interactionEnabled: true, daemonInteractionEnabled: true,
    } });
    // A global daemon Resource rejects a containing surface context; this is
    // the network boundary's real refusal, not a replacement Resource owner.
    machineResourceRpc.read.mockResolvedValue({ supported: true,
        result: { ok: false, reason: 'unavailable', code: 'plugin_resource_context_unavailable' } });
    try {
        // The current mounted target delivers its complete declarations late;
        // the physical surface does not remount or need re-adoption.
        resourceDeclarations = resourcesById;
        controller.updateMountedBindings?.({});
        const entry = controller.resourceStore?.getEntry('status');
        expect(entry).toBeDefined();
        const snapshot = await entry!.refresh();
        expect(snapshot.error).toBeUndefined();
        expect(JSON.parse(new TextDecoder().decode(snapshot.value!.bytes))).toEqual({ context: 'global' });
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        machineResourceRpc.read.mockResolvedValue(resourceResponse('a'));
        const asset = await controller.resourceStore!.getEntry('brand-icon').refresh();
        expect(asset.error).toBeUndefined();
        expect(asset.value).toBeDefined();
        expect(machineResourceRpc.read).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({ context: { kind: 'global' } }));
    } finally { controller.dispose(); await harness.dispose(); }
});

it.each([
    { code: 'collection_index_not_ready', composed: false },
    { code: 'collection_update_required', composed: false },
    { code: 'collection_content_mode_mismatch', composed: false },
    { code: 'collection_contract_inconsistent', composed: false },
    { code: 'collection_update_required', composed: true },
])('settles the Account Resource Collection refusal $code (composed=$composed) until its producer changes', async ({ code, composed }) => {
    let refused = true;
    let reads = 0;
    let observations = 0;
    let invalidate: (() => void) | undefined;
    // Only executable-module loading is substituted by the existing harness;
    // registration, Account Resource client and shared Resource store stay real.
    const leaf: PluginDynamicResourceRuntime = {
        read() {
            reads += 1;
            if (refused) throw new PluginError({ code });
            return '{}';
        },
        observe(notify) {
            observations += 1;
            invalidate = notify;
            return { dispose() { invalidate = undefined; } };
        },
    };
    const harness = await createPortableAccountResourceHarness(composed ? {
        async read(options) { return (await options.resources.read('leaf')).bytes; },
        observe(notify, options) { return options.resources.watch('leaf', notify); },
    } : leaf, composed ? { leaf } : {});
    vi.useFakeTimers();
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        await vi.advanceTimersByTimeAsync(1_000);
        expect({ reads, observations }).toEqual({ reads: 1, observations: 1 });
        expect(entry.getSnapshot()).toMatchObject({ pending: 'idle', error: { code, retryable: false } });
        expect(invalidate).toBeTypeOf('function');
        refused = false;
        invalidate!();
        await vi.advanceTimersByTimeAsync(0);
        expect(reads).toBe(2);
        expect(entry.getSnapshot()).toMatchObject({ freshness: 'fresh', subscription: 'live' });
    } finally {
        release(); store.dispose();
        await harness.dispose();
        vi.useRealTimers();
    }
});

it('shares one portable Account Resource read for the exact Session and withdraws its retired producer', async () => {
    const harness = await createPortableAccountResourceHarness();
    const { account, input, composition, pluginId } = harness;
    const first = createPluginDeclaredResourceStore(input)!;
    const second = createPluginDeclaredResourceStore(input)!;
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    try {
        const a = first.getEntry('status');
        const b = second.getEntry('status');
        releaseFirst = a.subscribe(() => {}, true);
        releaseSecond = b.subscribe(() => {}, true);
        await vi.waitFor(() => expect(a.getSnapshot().value).toBeDefined());
        expect(b.getSnapshot().value).toBe(a.getSnapshot().value);
        expect(JSON.parse(new TextDecoder().decode(a.getSnapshot().value!.bytes))).toEqual({ sessionId: 'session-portable', reads: 1 });
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        await composition.invalidatePlugin(pluginId);
        expect(a.getSnapshot().value).toBeUndefined();
        expect(b.getSnapshot().value).toBeUndefined();
        account.retire();
    } finally {
        releaseFirst(); releaseSecond(); first?.dispose(); second?.dispose();
        await harness.dispose();
    }
});

it('replaces a mounted outside Account Resource release and ignores its retired watch', async () => {
    installNativeRuntimeFetchBoundaryForTest();
    const account = await createAccountLifetime({ accountId: 'release-watch-account' });
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const pluginId = 'example.release-watch';
    const install = async (version: string, initialValue: string) => {
        const execution = { target: 'account', account: { artifactId: 'release-watch', exportName: 'activate' } };
        const parsed = parsePluginManifest({ schemaVersion: 2, id: pluginId, version, displayName: 'Release watch',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, contributes: {
                actions: [{ id: 'release', title: 'Release', scopes: ['global'], surfaces: ['plugin'],
                    execution, dangerLevel: 'safe', readOnly: true }],
                resources: [{ id: 'status', source: 'dynamic', scope: 'global', kind: 'config',
                    contentType: 'application/json', execution }],
            } });
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        let value = initialValue;
        const disposeWatch = vi.fn();
        const read = vi.fn(() => JSON.stringify({ value }));
        const watching = createDeferred<() => void>();
        const fixture = await installPortableAccountPluginReleaseForTest({ manifest: parsed.manifest,
            accountLifetime: account.lifetime, publishProjection: true, activate(api) {
                api.actions.register('release', async () => ({ version }));
                api.resources.registerDynamicResource('status', {
                    read,
                    observe(notify) {
                        watching.resolve(notify);
                        return { dispose: disposeWatch };
                    },
                });
            } });
        return { fixture, disposeWatch, read, watching, setValue(next: string) { value = next; } };
    };
    const first = await install('1.0.0', 'Old release');
    const renderResource = (projection: typeof first.fixture.projection | null) => {
        const declaration = projection?.resourcesById[`${pluginId}/status`];
        return <PluginContextualResourceStoreProvider>{declaration?.occurrenceId ? (
            <PluginContextualResourceState resource="status" binding={{ accountLifetime: account.lifetime,
                pluginId, machineId: null, serverId: account.lifetime.scope.serverId, accountResource: declaration,
                expectedCallerOccurrenceId: declaration.occurrenceId, context: { kind: 'global' } }}>
                {snapshot => snapshot?.value ? <Text>{new TextDecoder().decode(snapshot.value.bytes)}</Text> : null}
            </PluginContextualResourceState>
        ) : null}</PluginContextualResourceStoreProvider>;
    };
    let second: Awaited<ReturnType<typeof install>> | undefined;
    const screen = await renderScreen(renderResource(first.fixture.projection));
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Old release'));
        const notifyRetiredWatch = await first.watching.promise;
        await act(async () => screen.update(renderResource(first.fixture.disable())));
        await vi.waitFor(() => expect(first.disposeWatch).toHaveBeenCalledTimes(1));
        expect(screen.getTextContent()).not.toContain('Old release');
        await first.fixture.dispose();
        second = await install('1.1.0', 'Replacement release');
        await act(async () => screen.update(renderResource(second!.fixture.projection)));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Replacement release'));
        const notifyCurrentWatch = await second.watching.promise;

        const retiredReads = first.read.mock.calls.length;
        const currentReads = second.read.mock.calls.length;
        await act(async () => notifyRetiredWatch());
        expect(first.read).toHaveBeenCalledTimes(retiredReads);
        expect(second.read).toHaveBeenCalledTimes(currentReads);
        second.setValue('Updated replacement release');
        await act(async () => notifyCurrentWatch());
        await vi.waitFor(() => expect(second!.read).toHaveBeenCalledTimes(currentReads + 1));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Updated replacement release'));
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        await (second ?? first).fixture.dispose();
    }
});

it.each(['initial observation', 'live observation', 'dependent watch', 'repeated retirement with a fresh snapshot'] as const)('readmits a retired Account Resource projection during %s', async (phase) => {
    installNativeRuntimeFetchBoundaryForTest();
    const account = await createAccountLifetime({ accountId: 'nested-read-retirement' });
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const pluginId = 'example.retiring-account-source';
    const execution = { target: 'account', account: { artifactId: 'read-retirement', exportName: 'activate' } };
    const parsed = parsePluginManifest({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Read retirement source',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, contributes: {
            actions: [{ id: 'source', title: 'Source', scopes: ['global'], surfaces: ['plugin'],
                execution, dangerLevel: 'safe', readOnly: true }],
            resources: [{ id: 'status', source: 'dynamic', scope: 'session', kind: 'config',
                contentType: 'application/json', execution },
                { id: 'dependent', source: 'dynamic', scope: 'session', kind: 'config',
                    contentType: 'application/json', execution }],
        } });
    if (!parsed.ok) throw new Error(`Invalid authored read fixture: ${JSON.stringify(parsed.diagnostics)}`);
    let nativeReads = 0;
    let holdNative = phase === 'initial observation';
    let projectionRevision = 'initial-private-value';
    let accessRemoved = false;
    const initialObservation = createDeferred<void>();
    const replacementObservation = createDeferred<void>();
    const dependentObserving = createDeferred<void>();
    const invalidations: PluginActionReadInvalidation[] = [];
    const nativePending: ReturnType<typeof createDeferred<{ value: string }>>[] = [];
    const source = { pluginId, localId: 'source' };
    const fixture = await installPortableAccountPluginReleaseForTest({ manifest: parsed.manifest, accountLifetime: account.lifetime, publishProjection: true,
        activate(api) {
            api.actions.register('source', async () => {
                nativeReads++;
                if (accessRemoved) throw new PluginError({ code: 'permission_denied' });
                if (!holdNative) return { value: projectionRevision };
                const gate = createDeferred<{ value: string }>();
                nativePending.push(gate);
                return await gate.promise;
            }, { async observeRead(_input, invalidate) {
                invalidations.push(invalidate);
                if (phase === 'initial observation' && invalidations.length === 1) await initialObservation.promise;
                if (phase !== 'initial observation' && invalidations.length === 2) await replacementObservation.promise;
                return { dispose() {} };
            } });
            api.resources.registerDynamicResource('status', {
                async read(options) {
                    const result = await options.readAction(source, {}, { signal: options.signal });
                    if (!result.ok) throw new PluginError({ code: result.errorCode });
                    return JSON.stringify(result.result);
                },
                observe: (invalidate, options) => options.observeAction(source, {}, invalidate, { signal: options.signal }),
            });
            api.resources.registerDynamicResource('dependent', {
                async read(options) { return (await options.resources.read('status', { signal: options.signal })).bytes; },
                observe(invalidate, options) {
                    const watch = options.resources.watch('status', () => invalidate());
                    dependentObserving.resolve();
                    return watch;
                },
            });
        } });
    const declaration = fixture.projection.resourcesById[`${pluginId}/status`];
    if (!declaration) throw new Error('Expected admitted Account Resource declaration');
    if (phase === 'initial observation') {
        const context = { kind: 'session', sessionId: 'read-retirement-session' } as const;
        const { resources } = createTestResourceInvocationContext({ context });
        const client = createPluginAccountResourceClient({ pluginId, declaration, context, accountLifetime: account.lifetime,
            bindResources: () => resources, isCurrent: account.lifetime.isCurrent,
            readBaseline: (signal): Promise<PluginUiResourceSnapshot> => readPluginResourceStoreSnapshot(entry, signal, false, true),
        });
        const store = createPluginUiResourceStore({ client });
        const entry = store.getEntry('status');
        const release = entry.subscribe(() => {}, true);
        try {
            await vi.waitFor(() => expect(invalidations).toHaveLength(1));
            expect(entry.getSnapshot()).toMatchObject({ subscription: 'establishing', pending: 'initial' });
            expect(entry.getSnapshot().value).toBeUndefined();
            // This demand reaches the host while watch admission is pending.
            // It has no read grant yet and remains demanded across retirement.
            const snapshot = client.readResource('status');
            void snapshot.catch(() => {});
            await new Promise<void>(resolve => setImmediate(resolve));
            holdNative = false;
            projectionRevision = 'current-authority';
            invalidations[0]!.retire();
            const content = await snapshot;
            expect(new TextDecoder().decode(content.bytes)).toBe('{"value":"current-authority"}');
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({
                subscription: 'live', pending: 'idle', freshness: 'fresh', digest: content.digest,
            }));
            expect(invalidations).toHaveLength(2);
        } finally {
            initialObservation.resolve();
            for (const pending of nativePending) pending.resolve({ value: 'disposed' });
            release(); store.dispose(); await fixture.dispose();
        }
        return;
    }
    const store = createPluginDeclaredResourceStore({ accountLifetime: account.lifetime, pluginId, machineId: null,
        serverId: account.lifetime.scope.serverId, expectedCallerOccurrenceId: declaration.occurrenceId!,
        resourcesById: fixture.projection.resourcesById, resourceDeclarationsComplete: true, sessionId: 'read-retirement-session' });
    if (!store) throw new Error('Expected current Account Resource store');
    const entry = store.getEntry('status');
    if (phase === 'dependent watch' || phase === 'repeated retirement with a fresh snapshot') {
        const releaseSource = entry.subscribe(() => {}, true);
        const dependent = store.getEntry('dependent');
        let releaseDependent = () => {};
        let mounted: Awaited<ReturnType<typeof renderScreen>> | undefined;
        let shown: PluginUiResourceSnapshot | null = null;
        try {
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({
                subscription: 'live', pending: 'idle', value: expect.anything(),
            }));
            projectionRevision = 'configured-source';
            holdNative = true;
            invalidations[0]!.retire();
            await vi.waitFor(() => expect(invalidations).toHaveLength(2));
            expect(entry.getSnapshot()).toMatchObject({
                pending: 'initial', error: { code: 'expired_resource' },
            });
            if (phase !== 'dependent watch') {
                mounted = await renderScreen(<PluginContextualResourceStoreProvider>
                    <PluginContextualResourceState binding={{ accountLifetime: account.lifetime, pluginId, machineId: null,
                        serverId: account.lifetime.scope.serverId, accountResource: fixture.projection.resourcesById[`${pluginId}/dependent`]!,
                        expectedCallerOccurrenceId: declaration.occurrenceId!, context: { kind: 'session', sessionId: 'read-retirement-session' } }}
                    resource="dependent">
                        {snapshot => { shown = snapshot; return null; }}
                    </PluginContextualResourceState>
                </PluginContextualResourceStoreProvider>);
                await dependentObserving.promise;
                await act(async () => {
                    holdNative = false;
                    invalidations[1]!.retire();
                    replacementObservation.resolve();
                    for (const pending of nativePending) pending.resolve({ value: projectionRevision });
                });
                await vi.waitFor(() => {
                    expect(shown).toMatchObject({ freshness: 'fresh', pending: 'idle' });
                    expect(shown?.error).toBeUndefined();
                    expect(new TextDecoder().decode(shown!.value!.bytes)).toBe('{"value":"configured-source"}');
                });
                expect(invalidations).toHaveLength(2);
                // The next Refresh reopens the child watch and the same mounted
                // dependency continues receiving pushes from that entry.
                await act(async () => { await entry.refresh(); });
                await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('live'));
                await act(async () => {
                    projectionRevision = 'updated-source';
                    invalidations[2]!();
                });
                await vi.waitFor(() => {
                    expect(shown?.value && new TextDecoder().decode(shown.value.bytes)).toBe('{"value":"updated-source"}');
                });
                return;
            }
            releaseDependent = dependent.subscribe(() => {}, true);
            await dependentObserving.promise;
            const refreshed = dependent.refresh({ supersede: true });
            holdNative = false;
            replacementObservation.resolve();
            for (const pending of nativePending) pending.resolve({ value: projectionRevision });
            await refreshed;
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({
                subscription: 'live', pending: 'idle', value: expect.anything(),
            }));
            expect(new TextDecoder().decode(entry.getSnapshot().value!.bytes)).toBe('{"value":"configured-source"}');
            await vi.waitFor(() => expect(dependent.getSnapshot()).toMatchObject({
                subscription: 'live', pending: 'idle', value: entry.getSnapshot().value,
            }));
            expect(invalidations).toHaveLength(2);
            projectionRevision = 'updated-source';
            invalidations[1]!();
            await vi.waitFor(() => {
                expect(dependent.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' });
                expect(new TextDecoder().decode(dependent.getSnapshot().value!.bytes)).toBe('{"value":"updated-source"}');
            });
            expect(invalidations).toHaveLength(2);
        } finally {
            replacementObservation.resolve();
            for (const pending of nativePending) pending.resolve({ value: projectionRevision });
            await mounted?.unmount();
            releaseDependent(); releaseSource(); store.dispose(); await fixture.dispose();
        }
        return;
    }
    const decode = vi.fn((content: NonNullable<PluginUiResourceSnapshot['value']>, _previous: { text: string } | undefined) => ({
        text: new TextDecoder().decode(content.bytes),
    }));
    const projection: PluginUiResourceValueProjection<{ text: string }> = { decode };
    const selected = entry.select(projection, snapshot => snapshot);
    const presented: ReturnType<typeof selected.getSnapshot>[] = [];
    const release = selected.subscribe(() => { presented.push(selected.getSnapshot()); }, true);
    try {
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ subscription: 'live', value: expect.anything() }));
        expect(entry.getSnapshot().error).toBeUndefined();
        expect(nativeReads).toBe(1);
        expect(invalidations).toHaveLength(1);
        const oldBytes = entry.getSnapshot().value;
        const oldTypedValue = selected.getSnapshot().value;
        holdNative = true;
        invalidations[0]!();
        await vi.waitFor(() => expect(nativePending).toHaveLength(1));
        expect(entry.getSnapshot().value).toBe(oldBytes);
        expect(selected.getSnapshot().value).toBe(oldTypedValue);

        invalidations[0]!.retire();
        expect(entry.getSnapshot().value).toBeUndefined();
        expect(entry.getSnapshot().digest).toBeUndefined();
        expect(selected.getSnapshot().value).toBeUndefined();
        await vi.waitFor(() => expect(invalidations).toHaveLength(2));
        holdNative = false;
        projectionRevision = 'replacement-private-value';
        // Refresh joins fresh admission even if the replacement observer itself retires.
        const refreshed = selected.refresh({ supersede: true });
        invalidations[1]!.retire();
        nativePending[0]!.resolve({ value: 'late-old-private-value' });
        await refreshed;
        await vi.waitFor(() => expect(selected.getSnapshot().value?.text).toBe('{"value":"replacement-private-value"}'));
        replacementObservation.resolve();
        expect(decode).toHaveBeenLastCalledWith(expect.anything(), undefined, 'read');
        expect(entry.getSnapshot().subscription).toBe('reconnecting');
        await selected.refresh({ supersede: true });
        await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('live'));
        expect(invalidations).toHaveLength(3);
        accessRemoved = true;
        invalidations[2]!.retire();
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({
            pending: 'idle', subscription: 'ended', error: { code: 'permission_denied' },
        }));
        expect(selected.getSnapshot().value).toBeUndefined();
        expect(presented.some(snapshot => snapshot.value?.text.includes('late-old-private-value'))).toBe(false);
        expect(new Set(presented.flatMap(snapshot => snapshot.pending === 'idle' && snapshot.error ? [snapshot.error.code] : [])))
            .toEqual(new Set(['permission_denied']));
    } finally {
        release(); store.dispose();
        replacementObservation.resolve();
        for (const pending of nativePending) pending.resolve({ value: 'disposed' });
        await fixture.dispose();
    }
});

it('supplies one unopened Account Resource with admitted Session SCM facts and withdraws its old HEAD demand', async () => {
    const observations: Array<Readonly<{ context: unknown; signal: AbortSignal }>> = [];
    const read = vi.fn((options: Parameters<PluginDynamicResourceRuntime['read']>[0]) => JSON.stringify(options.context));
    const harness = await createPortableAccountResourceHarness({ read,
        observe(_notify, options) { observations.push({ context: options.context, signal: options.signal }); return { dispose() {} }; } });
    const target = { kind: 'session' as const, sessionId: 'session-portable', repository: {
        kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/repo',
    }, branch: 'feature/ci', headOid: 'abc123' };
    const first = createPluginDeclaredResourceStore({ ...harness.input, target })!;
    const second = createPluginDeclaredResourceStore({ ...harness.input, target: structuredClone(target) })!;
    const a = first.getEntry('status');
    const b = second.getEntry('status');
    const releaseA = a.subscribe(() => {}, true);
    const releaseB = b.subscribe(() => {}, true);
    let replacement: ReturnType<typeof createPluginDeclaredResourceStore> = null;
    let releaseReplacement = () => {};
    try {
        await vi.waitFor(() => expect(a.getSnapshot().value).toBeDefined());
        expect(JSON.parse(new TextDecoder().decode(a.getSnapshot().value!.bytes))).toEqual({ kind: 'session', sessionId: target.sessionId, target });
        expect(b.getSnapshot().value).toBe(a.getSnapshot().value);
        expect(read).toHaveBeenCalledTimes(1);
        expect(observations[0]?.context).toEqual({ kind: 'session', sessionId: target.sessionId, target });
        releaseA(); releaseB(); first.dispose(); second.dispose();
        await vi.waitFor(() => expect(observations[0]?.signal.aborted).toBe(true));
        const nextTarget = { ...target, headOid: 'def456' };
        replacement = createPluginDeclaredResourceStore({ ...harness.input, target: nextTarget })!;
        const next = replacement.getEntry('status');
        releaseReplacement = next.subscribe(() => {}, true);
        await vi.waitFor(() => expect(next.getSnapshot().value).toBeDefined());
        expect(JSON.parse(new TextDecoder().decode(next.getSnapshot().value!.bytes))).toEqual({ kind: 'session', sessionId: target.sessionId, target: nextTarget });
        harness.account.retire();
        expect(next.getSnapshot().value).toBeUndefined();
        expect(observations.at(-1)?.signal.aborted).toBe(true);
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
    } finally {
        releaseA(); releaseB(); releaseReplacement(); first.dispose(); second.dispose(); replacement?.dispose(); await harness.dispose();
    }
});

it.each(['session', 'project'] as const)('shares labelled %s count chrome with the portable Account Resource without a Machine transport', async kind => {
    const read = vi.fn(() => JSON.stringify({ running: 2, failed: 1 }));
    const observe = vi.fn(() => ({ dispose() {} }));
    const harness = await createPortableAccountResourceHarness({ read, observe }, {}, kind === 'project' ? 'surface' : 'session');
    const context = readProjectWidgetAreaContextV1({ serverId: harness.account.lifetime.scope.serverId,
        projectRef: { id: 'checkout-a', projectKey: 'project-a', serverId: harness.account.lifetime.scope.serverId,
            machineId: 'unselected-machine', rootPath: '/repo', createdAtMs: 1 }, activeCheckout: null, authority: harness.account.lifetime });
    const target = kind === 'session' ? { kind: 'session' as const, sessionId: harness.input.sessionId, branch: 'feature/ci', headOid: 'abc123' }
        : readPluginProjectTarget(context.target!);
    const destination = normalizePluginUiDestinationBindingV1({ pluginId: harness.pluginId, destinationId: 'builds', rendererId: 'native',
        container: kind === 'session' ? 'rightSidebarTab' : 'appPage', target: { kind } })!;
    const placement: PluginUiPhysicalSurfacePlacementProjection = {
        id: `surfacePlacement:${harness.pluginId}:builds`, descriptorId: 'builds', pluginId: harness.pluginId,
        occurrenceId: harness.input.expectedCallerOccurrenceId, contributionKind: 'surfacePlacement', binding: destination, target: destination.target,
        renderer: { kind: 'declarative', contributionId: 'native' }, display: { title: 'Builds', counts: { resourceId: 'status',
            items: [{ field: 'running', label: 'Running' }, { field: 'failed', label: 'Failed' }] } },
        availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
    };
    const body = createPluginDeclaredResourceStore({ ...harness.input, target,
        ...(kind === 'project' ? { surfaceContext: resolvePluginSidebarResourceContext({ binding: destination, target })! } : {}) })!;
    const entry = body.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    const projection = widgetProjectionOf([], {}, harness.input.resourcesById);
    const [tab] = resolveRightSidebarPluginTabs({ scope: 'session', placements: kind === 'session' ? [placement] : [] });
    const { ProjectPageChromeCounts } = await import('@/components/projects/navigation/ProjectPageChromeCounts');
    const { resolveProjectPageCatalog } = await import('@/components/projects/detail/projectPageCatalog');
    const pages = resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'checkout-a', serverId: harness.account.lifetime.scope.serverId },
        placements: kind === 'project' ? [placement] : [], policyContext: context.policyContext });
    let shown: readonly Readonly<{ field: string; label: string; count: number | null }>[] | undefined;
    const screen = await renderScreen(<PluginContextualResourceStoreProvider>
        {kind === 'project' ? <ProjectPageChromeCounts pages={pages} context={context} projection={projection} authority={harness.account.lifetime}>
            {counted => { shown = counted.at(-1)?.counts; return null; }}
        </ProjectPageChromeCounts> : <PluginRightSidebarCountState descriptor={{ tab: tab!, target, sessionId: harness.input.sessionId,
            runtime: { pluginUiProjection: projection, machineId: null,
                serverId: harness.account.lifetime.scope.serverId, accountLifetime: harness.account.lifetime, interactionEnabled: true } }}>
            {(_scalar, items) => { shown = items; return null; }}
        </PluginRightSidebarCountState>}
    </PluginContextualResourceStoreProvider>);
    try {
        await vi.waitFor(() => expect(shown).toEqual([{ field: 'running', label: 'Running', count: 2 }, { field: 'failed', label: 'Failed', count: 1 }]));
        expect(read).toHaveBeenCalledTimes(1);
        expect(observe).toHaveBeenCalledTimes(1);
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        expect(machineResourceRpc.open).not.toHaveBeenCalled();
        harness.account.retire();
        await vi.waitFor(() => expect(shown?.map(item => item.count)).toEqual([null, null]));
    } finally { release(); await screen.unmount(); body.dispose(); await harness.dispose(); }
});

it('keeps a portable Resource watch establishing until async attachment succeeds and preserves attach failure', async () => {
    const attached = createDeferred<Disposable>();
    const runtime: PluginDynamicResourceRuntime = { read: () => '{}', observe: () => attached.promise };
    const harness = await createPortableAccountResourceHarness(runtime);
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    const failure = Object.assign(new Error('Dependency admission failed'), { code: 'dependency_denied', retryable: false });
    try {
        expect(entry.getSnapshot().subscription).toBe('establishing');
        expect(entry.getSnapshot().value).toBeUndefined();
        attached.reject(failure);
        await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('ended'));
        expect(entry.getSnapshot().error).toMatchObject({ code: 'dependency_denied' });
    } finally { attached.resolve({ dispose() {} }); release(); store.dispose(); await harness.dispose(); }
});

it.each(['request', 'registration', 'Account'] as const)('disposes a late async Resource observer after %s cancellation', async cause => {
    const attached = createDeferred<Disposable>();
    const observing = createDeferred<void>();
    const dispose = vi.fn();
    const harness = await createPortableAccountResourceHarness({ read: () => '{}', observe() { observing.resolve(); return attached.promise; } });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        expect(entry.getSnapshot().subscription).toBe('establishing');
        await observing.promise;
        if (cause === 'request') release();
        else if (cause === 'registration') await harness.composition.invalidatePlugin(harness.pluginId);
        else harness.account.retire();
        attached.resolve({ dispose });
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        expect(entry.getSnapshot().subscription).not.toBe('live');
    } finally { attached.resolve({ dispose }); release(); store.dispose(); await harness.dispose(); }
});

it('admits the first Account Resource baseline through a Machine capability change', async () => {
    const observing = createDeferred<AbortSignal>();
    const reading = createDeferred<AbortSignal>();
    const ready = createDeferred<void>();
    const harness = await createPortableAccountResourceHarness({
        async read(options) { reading.resolve(options.signal); await ready.promise; return '{"linked":true}'; },
        async observe(_notify, options) {
            observing.resolve(options.signal);
            await ready.promise;
            return { dispose() {} };
        },
    });
    const machineId = 'session-machine';
    let resourceCapability = { readable: true, dynamic: true };
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: harness.pluginId, contributionId: 'links', surfaceId: 'session-links', placement: 'sessionPane',
        platform: 'web', rendererKind: 'reactNative', channel: 'internal', machineId, serverId: harness.input.serverId,
        occurrenceId: harness.input.expectedCallerOccurrenceId, accountLifetime: harness.account.lifetime,
        sessionId: harness.input.sessionId, interactionEnabled: true, daemonInteractionEnabled: true,
        readActionInputFacts: () => ({ resourceCapability, resourceDeclarations: harness.input.resourcesById }),
    } });
    const entry = controller.resourceStore!.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        const [observeSignal, readSignal] = await Promise.all([observing.promise, reading.promise]);
        resourceCapability = { readable: false, dynamic: false };
        controller.updateMountedBindings?.({});
        expect(observeSignal.aborted).toBe(false);
        expect(readSignal.aborted).toBe(false);
        ready.resolve();
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ subscription: 'live', freshness: 'fresh' }));
        expect(new TextDecoder().decode(entry.getSnapshot().value?.bytes)).toBe('{"linked":true}');
    } finally { ready.resolve(); release(); controller.dispose(); await harness.dispose(); }
});

it('keeps what a page read while its computer is out of reach, and reads anew on another computer', async () => {
    const harness = await createPortableAccountResourceHarness({ read: () => '{"sites":[]}', observe: () => ({ dispose() {} }) });
    const serverIdentityId = 'srv_fixture';
    const originOn = (machineId: string) => ({ serverIdentityId, materializationRef: { serverIdentityId, machineId,
        materializationId: 'installation', pluginId: harness.pluginId, version: '1.0.0', sourceClass: 'localPath' as const } });
    const reachable = (machineId: string) => ({ machineId, executionOrigin: originOn(machineId),
        machinePresentationOrigin: originOn(machineId), resourceCapability: { readable: true, dynamic: true },
        resourceDeclarations: harness.input.resourcesById });
    let current: Partial<BoundPluginSurfaceFacts> = reachable('machine-a');
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: harness.pluginId, contributionId: 'sites', surfaceId: 'sites', placement: 'appSurface',
        platform: 'web', rendererKind: 'reactNative', channel: 'internal', machineId: null, serverId: harness.input.serverId,
        occurrenceId: harness.input.expectedCallerOccurrenceId, accountLifetime: harness.account.lifetime,
        sessionId: harness.input.sessionId, interactionEnabled: true, daemonInteractionEnabled: true,
        readActionInputFacts: () => current,
    } });
    const entry = controller.resourceStore!.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    const read = () => new TextDecoder().decode(entry.getSnapshot().value?.bytes);
    try {
        await vi.waitFor(() => expect(read()).toBe('{"sites":[]}'));
        current = { machineId: null, executionOrigin: null, machinePresentationOrigin: originOn('machine-a') };
        controller.updateMountedBindings?.({});
        expect(read()).toBe('{"sites":[]}');
        // The computer is back before it says again which data it offers.
        current = { ...reachable('machine-a'), resourceDeclarations: undefined };
        controller.updateMountedBindings?.({});
        expect(read()).toBe('{"sites":[]}');
        current = reachable('machine-a');
        controller.updateMountedBindings?.({});
        expect(read()).toBe('{"sites":[]}');
        current = reachable('machine-b');
        controller.updateMountedBindings?.({});
        expect(entry.getSnapshot()).toMatchObject({ error: { code: 'plugin_surface_retired' } });
    } finally { release(); controller.dispose(); await harness.dispose(); }
});

it('preserves the cancellation source and request ID when a Resource cancels its own Action dependency', async () => {
    installNativeRuntimeFetchBoundaryForTest();
    const account = await createAccountLifetime({ accountId: 'resource-action-cancellation' });
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const pluginId = 'example.resource-action-cancellation';
    const execution = { target: 'account', account: { artifactId: 'read-cancellation', exportName: 'activate' } };
    const parsed = parsePluginManifest({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Resource cancellation',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, contributes: {
            actions: [{ id: 'source', title: 'Source', scopes: ['global'], surfaces: ['plugin'],
                execution, dangerLevel: 'safe', readOnly: true }],
            resources: [{ id: 'status', source: 'dynamic', scope: 'session', kind: 'config',
                contentType: 'application/json', execution }],
        } });
    if (!parsed.ok) throw new Error('Expected a valid Account plugin fixture');
    const dependency = new AbortController();
    const requested = createDeferred<string | undefined>();
    const finish = createDeferred<{ value: string }>();
    const fixture = await installPortableAccountPluginReleaseForTest({ manifest: parsed.manifest, accountLifetime: account.lifetime,
        publishProjection: true, activate(api) {
            api.actions.register('source', async (_input, context) => {
                requested.resolve(context.requestId);
                return await finish.promise;
            });
            api.resources.registerDynamicResource('status', {
                async read(options) {
                    const result = await options.readAction({ pluginId, localId: 'source' }, {}, { signal: dependency.signal });
                    if (result.ok) return JSON.stringify(result.result);
                    return JSON.stringify({ code: result.errorCode, details: result.details });
                },
                observe: () => ({ dispose() {} }),
            });
        } });
    const store = createPluginDeclaredResourceStore({ accountLifetime: account.lifetime, pluginId, machineId: null,
        serverId: account.lifetime.scope.serverId, expectedCallerOccurrenceId: fixture.projection.resourcesById[`${pluginId}/status`]!.occurrenceId!,
        resourcesById: fixture.projection.resourcesById, resourceDeclarationsComplete: true, sessionId: 'resource-action-cancellation-session' })!;
    try {
        const snapshot = store.getEntry('status').refresh();
        const requestId = await requested.promise;
        expect(requestId).toEqual(expect.any(String));
        dependency.abort();
        expect(JSON.parse(new TextDecoder().decode((await snapshot).value?.bytes))).toMatchObject({
            code: 'plugin_action_aborted', details: { requestId, abortSource: 'resource_action_caller' },
        });
    } finally { finish.resolve({ value: 'late result' }); store.dispose(); await fixture.dispose(); }
});

it('admits a completed async Resource observer and rejects an invalid observer', async () => {
    const attached = createDeferred<Disposable>();
    const dispose = vi.fn();
    const harness = await createPortableAccountResourceHarness({ read: () => '{}', observe: () => attached.promise });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        attached.resolve({ dispose });
        await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('live'));
        release(); release();
        expect(dispose).toHaveBeenCalledTimes(1);
    } finally { release(); store.dispose(); await harness.dispose(); }
    const invalid = await createPortableAccountResourceHarness({ read: () => '{}',
        // A trusted JS plugin can still violate its typed runtime boundary.
        observe: () => Promise.resolve({}) as Promise<Disposable> });
    const invalidStore = createPluginDeclaredResourceStore(invalid.input)!;
    const invalidEntry = invalidStore.getEntry('status');
    const releaseInvalid = invalidEntry.subscribe(() => {}, true);
    try { await vi.waitFor(() => expect(invalidEntry.getSnapshot().error).toMatchObject({ code: 'plugin_resource_observation_invalid' })); }
    finally { releaseInvalid(); invalidStore.dispose(); await invalid.dispose(); }
});

it('fails Account watch admission when its shared baseline read fails and releases the attached observer', async () => {
    const failure = Object.assign(new Error('Baseline read denied'), { code: 'baseline_denied', retryable: false });
    const dispose = vi.fn();
    const harness = await createPortableAccountResourceHarness({ read: () => { throw failure; }, observe: () => ({ dispose }) });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        await vi.waitFor(() => expect(entry.getSnapshot().error?.code).toBe('baseline_denied'));
        expect(entry.getSnapshot().subscription).not.toBe('live');
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    } finally { release(); store.dispose(); await harness.dispose(); }
});

it('settles an explicit warm Account Resource refresh when the retained bytes are unchanged', async () => {
    let nextRead: ReturnType<typeof createDeferred<string>> | undefined;
    const unchanged = JSON.stringify({ connections: [] });
    const harness = await createPortableAccountResourceHarness({
        read: () => nextRead?.promise ?? unchanged,
        observe: () => ({ dispose() {} }),
    }, {}, 'global');
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({
            subscription: 'live', pending: 'idle', freshness: 'fresh',
        }));
        const retained = entry.getSnapshot().value;
        expect(retained).toBeDefined();
        for (let attempt = 0; attempt < 2; attempt += 1) {
            nextRead = createDeferred<string>();
            const refreshed = entry.refresh();
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ pending: 'refresh', freshness: 'stale' }));
            expect(entry.getSnapshot().value).toBe(retained);
            nextRead.resolve(unchanged);
            await expect(refreshed).resolves.toMatchObject({ subscription: 'live', pending: 'idle', freshness: 'fresh' });
            expect(entry.getSnapshot().value).toBe(retained);
        }
    } finally {
        nextRead?.resolve(unchanged);
        release(); store.dispose(); await harness.dispose();
    }
});

it('shares a parent Resource dependency with direct UI demand and releases it when parent demand ends', async () => {
    let value = 'first';
    let invalidate = () => {};
    let reads = 0;
    const stopped = vi.fn();
    const harness = await createPortableAccountResourceHarness({
        async read(options) { return (await options.resources.read('relations', { signal: options.signal })).bytes; },
        async observe(changed, options) { return await options.resources.watch('relations', () => changed()); },
    }, { relations: { read() { reads += 1; return JSON.stringify({ value }); },
        observe(changed) { invalidate = changed; return { dispose: stopped }; } } });
    const parent = createPluginDeclaredResourceStore(harness.input)!;
    const direct = createPluginDeclaredResourceStore(harness.input)!;
    const a = parent.getEntry('status');
    const b = direct.getEntry('relations');
    let releaseA = a.subscribe(() => {}, true);
    const releaseB = b.subscribe(() => {}, true);
    try {
        await vi.waitFor(() => {
            expect(a.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' });
            expect(a.getSnapshot().value).toBeDefined();
            expect(b.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' });
        });
        expect(JSON.parse(new TextDecoder().decode(a.getSnapshot().value!.bytes))).toEqual({ value: 'first' });
        expect(a.getSnapshot().value?.bytes).toEqual(b.getSnapshot().value?.bytes);
        expect(reads).toBe(1);
        value = 'second'; invalidate();
        await vi.waitFor(() => expect(JSON.parse(new TextDecoder().decode(a.getSnapshot().value!.bytes))).toEqual({ value: 'second' }));
        expect(reads).toBe(2);
        releaseA();
        expect(stopped).not.toHaveBeenCalled();
        releaseA = a.subscribe(() => {}, true);
        await vi.waitFor(() => expect(a.getSnapshot().subscription).toBe('live'));
        expect(reads).toBe(2);
        releaseB();
        expect(stopped).not.toHaveBeenCalled();
        releaseA();
        expect(stopped).toHaveBeenCalledTimes(1);
    } finally { releaseA(); releaseB(); parent.dispose(); direct.dispose(); await harness.dispose(); }
});

it('isolates own Resource read bytes from the child snapshot shared with direct UI demand', async () => {
    let reads = 0;
    class AliasingBytes extends Uint8Array {
        override slice(): this { return this; }
    }
    const harness = await createPortableAccountResourceHarness({
        async read(options) {
            const child = await options.resources.read('relations', { signal: options.signal });
            child.bytes.fill(0);
            return '{}';
        },
        async observe(changed, options) { return await options.resources.watch('relations', () => changed()); },
    }, { relations: { read() { reads += 1; return new AliasingBytes(new TextEncoder().encode('{"value":"intact"}')); },
        observe: () => ({ dispose() {} }) } });
    const parent = createPluginDeclaredResourceStore(harness.input)!;
    const direct = createPluginDeclaredResourceStore(harness.input)!;
    const a = parent.getEntry('status');
    const b = direct.getEntry('relations');
    const releaseA = a.subscribe(() => {}, true);
    const releaseB = b.subscribe(() => {}, true);
    try {
        await vi.waitFor(() => expect(a.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' }));
        expect(a.getSnapshot().value).toBeDefined();
        expect(JSON.parse(new TextDecoder().decode(b.getSnapshot().value!.bytes))).toEqual({ value: 'intact' });
        expect(reads).toBe(1);
    } finally { releaseA(); releaseB(); parent.dispose(); direct.dispose(); await harness.dispose(); }
});

it.each([false, true])('releases child live demand when its parent becomes static, preserving independent child demand: %s', async directDemand => {
    let invalidate = () => {};
    let reads = 0;
    const stopped = vi.fn();
    const harness = await createPortableAccountResourceHarness({
        async read(options) { return (await options.resources.read('relations', { signal: options.signal })).bytes; },
        async observe(changed, options) { return await options.resources.watch('relations', () => changed()); },
    }, { relations: { read() { reads += 1; return JSON.stringify({ reads }); },
        observe(changed) { invalidate = changed; return { dispose: stopped }; } } });
    const parent = createPluginDeclaredResourceStore(harness.input)!;
    const direct = createPluginDeclaredResourceStore(harness.input)!;
    const a = parent.getEntry('status');
    const b = direct.getEntry('relations');
    const releaseLive = a.subscribe(() => {}, true);
    const releaseStatic = a.subscribe(() => {}, false);
    const releaseDirect = directDemand ? b.subscribe(() => {}, true) : () => {};
    try {
        await vi.waitFor(() => expect(a.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' }));
        expect(reads).toBe(1);
        releaseLive();
        await vi.waitFor(() => expect(a.getSnapshot().subscription).not.toBe('live'));
        expect(a.getSnapshot().value).toBeDefined();
        if (directDemand) {
            expect(stopped).not.toHaveBeenCalled();
            invalidate();
            await vi.waitFor(() => expect(reads).toBe(2));
            expect(JSON.parse(new TextDecoder().decode(a.getSnapshot().value!.bytes))).toEqual({ reads: 1 });
            releaseDirect();
        }
        await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
        const settledReads = reads;
        invalidate();
        await Promise.resolve();
        expect(reads).toBe(settledReads);
    } finally { releaseLive(); releaseStatic(); releaseDirect(); parent.dispose(); direct.dispose(); await harness.dispose(); }
});

it('releases an explicitly disposed child watch while its parent remains live', async () => {
    let stopChild: Disposable | undefined;
    const stopped = vi.fn();
    const harness = await createPortableAccountResourceHarness({
        read: () => '{}',
        async observe(_changed, options) {
            stopChild = await options.resources.watch('relations', () => {});
            return { dispose: () => stopChild?.dispose() };
        },
    }, { relations: { read: () => '{}', observe: () => ({ dispose: stopped }) } });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try {
        await vi.waitFor(() => expect(entry.getSnapshot().subscription).toBe('live'));
        await stopChild!.dispose();
        expect(stopped).toHaveBeenCalledTimes(1);
        expect(entry.getSnapshot().subscription).toBe('live');
    } finally { release(); store.dispose(); await harness.dispose(); }
});

it('rejects cyclic own Resource dependencies without leaving attachment pending', async () => {
    const harness = await createPortableAccountResourceHarness({
        async read(options) { return (await options.resources.read('relations')).bytes; },
        async observe(changed, options) { return await options.resources.watch('relations', () => changed()); },
    }, { relations: {
        async read(options) { return (await options.resources.read('status')).bytes; },
        async observe(changed, options) { return await options.resources.watch('status', () => changed()); },
    } });
    const store = createPluginDeclaredResourceStore(harness.input)!;
    const entry = store.getEntry('status');
    const release = entry.subscribe(() => {}, true);
    try { await vi.waitFor(() => expect(entry.getSnapshot().error?.code).toBe('plugin_resource_dependency_cycle')); }
    finally { release(); store.dispose(); await harness.dispose(); }
});

function installLiveResourceRpc(input?: Readonly<{
    read?: (call: number) => ReturnType<typeof resourceResponse>;
    openMarker?: (options: Readonly<{ subscriptionId: string; expectedCallerOccurrenceId: string }>) => string;
    onNext?: (options: Readonly<{ subscriptionId: string; signal: AbortSignal }>) => Promise<unknown>;
}>) {
    const nextSignals: AbortSignal[] = [];
    let reads = 0;
    machineResourceRpc.read.mockReset();
    machineResourceRpc.open.mockReset();
    machineResourceRpc.next.mockReset();
    machineResourceRpc.close.mockReset();
    machineResourceRpc.read.mockImplementation(async () => (
        input?.read?.(++reads) ?? resourceResponse('a')
    ));
    machineResourceRpc.open.mockImplementation(async (
        _machineId: string,
        options: Readonly<{ subscriptionId: string; expectedCallerOccurrenceId: string }>,
    ) => watchOpenResponse(options.subscriptionId, input?.openMarker?.(options) ?? 'a'));
    machineResourceRpc.next.mockImplementation(async (
        _machineId: string,
        options: Readonly<{ subscriptionId: string; signal: AbortSignal }>,
    ) => {
        nextSignals.push(options.signal);
        if (input?.onNext) return await input.onNext(options);
        return await new Promise((resolve) => {
            options.signal.addEventListener('abort', () => {
                resolve({ supported: false as const, reason: 'aborted' as const });
            }, { once: true });
        });
    });
    machineResourceRpc.close.mockResolvedValue(undefined);
    return { nextSignals };
}

function ResourceProbe(props: Readonly<{
    binding: PluginContextualResourceBinding;
    onSnapshot(snapshot: PluginUiResourceSnapshot | null): void;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>): React.ReactElement {
    return (
        <PluginContextualResourceState
            binding={props.binding}
            resource={RESOURCE_ID}
            {...(props.signal === undefined ? {} : { signal: props.signal })}
            {...(props.isCurrent === undefined ? {} : { isCurrent: props.isCurrent })}
        >
            {(snapshot) => {
                props.onSnapshot(snapshot);
                return null;
            }}
        </PluginContextualResourceState>
    );
}

describe('PluginContextualResourceStoreProvider', () => {
    it('renders admitted data documents without repeating whole-document admission', async () => {
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const draft = { v: 1, id: 'admitted-metrics', name: 'Metrics',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
            provenance: { source: { kind: 'authored' } },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'stack', children:
                Array.from({ length: 128 }, (_, index) => ({ kind: 'metric', label: `Metric ${index}`,
                    data: { kind: 'value', value: index }, value: { path: [], type: 'number' } })) } } } };
        // The definition ingress remains strict, including semantic data-field admission.
        expect(WidgetDefinitionV1Schema.safeParse({ ...draft, body: { kind: 'declarative', document: {
            version: 1, root: { kind: 'metric', label: 'Invalid', data: { kind: 'value', value: 'private' },
                value: { path: [], type: 'number' } },
        } } }).success).toBe(false);
        const definition = WidgetDefinitionV1Schema.parse(draft);
        if (definition.body.kind !== 'declarative') throw new Error('Expected declarative definition');
        const document = definition.body.document;
        const runtime = { pluginUiProjection: null, pluginBrowserProjection: null, phase: 'establishing' as const,
            interactionEnabled: false, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: account.lifetime };
        // Observe the real schema; do not replace admission or any rendering logic.
        const admission = vi.spyOn(PluginDeclarativeDocumentV1Schema, 'safeParse');
        let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            screen = await renderScreen(<DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                accountLifetime={account.lifetime} isCurrent={account.lifetime.isCurrent} testID="admitted-data" />);
            expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(128);
            await screen.update(<DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                accountLifetime={account.lifetime} isCurrent={account.lifetime.isCurrent} testID="admitted-data-update" />);
            expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(128);
            expect(admission).toHaveBeenCalledTimes(0);
        } finally { admission.mockRestore(); await screen?.unmount(); }
    });

    it('measures Canvas read/watch demand before and after viewport deferral through the real Resource transport', async () => {
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const surface = { ...a.lifetime.scope, owner: { kind: 'workBoard', boardId: 'demand' } } as const;
        const widgets: WorkBoardWidgetPlacementV1[] = ['top', 'bottom', 'right'].map(id => ({ kind: 'widget', size: 'medium',
            ref: { surface, instanceId: id }, instance: { v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.composer', localId: 'widget' } }, bindings: {} } }));
        const positions = { [buildWorkBoardWidgetKeyV1(widgets[0]!.ref)]: { x: 0, y: 0 },
            [buildWorkBoardWidgetKeyV1(widgets[1]!.ref)]: { x: 0, y: 4000 },
            [buildWorkBoardWidgetKeyV1(widgets[2]!.ref)]: { x: 4000, y: 0 } };
        const board = { ...createWorkBoardV1({ id: 'demand', name: 'Demand' }), widgets, positionsByItemRef: positions };
        const entityRuntime = createEntityDragDropRuntime();
        const entityBinding: WorkBoardEntityBinding = { scope: a.lifetime.scope, runtime: entityRuntime, isCurrent: a.lifetime.isCurrent,
            getContext: () => ({ scope: a.lifetime.scope, board, membership: projectBoardMembership(board, { sections: {}, filtered: null, isHomeMounted: () => true }), isHomeMounted: () => true }),
            execute: async () => { throw new Error('This read-demand workload performs no move'); } };
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } }, value: { path: [], type: 'number' } } });
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }],
            { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'), occurrenceId: 'occurrence-42' } },
            { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        async function run(mode: 'eager' | 'demanded') {
            installLiveResourceRpc();
            const renderWidget: BoardCanvasWidgetRender = (widget, state) => <WidgetFrame testID={`demand-frame:${widget.title}`}
                frameStyle="card" placement="board" title={widget.title} menu={state.grip} body={{ kind: 'content',
                    children: mode === 'eager' || state.active ? <DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                        accountLifetime={a.lifetime} sessionId={widget.title} isCurrent={a.lifetime.isCurrent} testID={`demand-data:${widget.title}`} /> : null }} />;
            const screen = await renderScreen(<BoardCanvas cards={[]} widgets={widgets.map(placement => ({ key: buildWorkBoardWidgetKeyV1(placement.ref), title: placement.instance.id, placement }))}
                renderWidget={renderWidget} positionsByItemRef={positions} snap binding={entityBinding} onOpen={() => {}} />);
            await act(async () => {
                screen.findHostByTestId('board-canvas')!.props.onLayout({ nativeEvent: { layout: { width: 900, height: 200 } } });
                for (const placement of widgets) {
                    let node = screen.findHostByTestId(`board-canvas-widget:${buildWorkBoardWidgetKeyV1(placement.ref)}`)!;
                    while (!node.props.onLayout) node = node.parent!;
                    node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 100 } } });
                }
            });
            const count = mode === 'eager' ? 3 : 1;
            await vi.waitFor(() => expect(machineResourceRpc.open.mock.calls).toHaveLength(count));
            expect(machineResourceRpc.read.mock.calls).toHaveLength(count);
            expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(count);
            expect(widgets.every(placement => screen.findHostByTestId(`demand-frame:${placement.instance.id}`))).toBe(true);
            if (mode === 'demanded') {
                await act(async () => { screen.findHostByTestId('board-canvas')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 4000 } } }); });
                await vi.waitFor(() => expect(machineResourceRpc.open.mock.calls).toHaveLength(2));
                expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(1);
                expect(machineResourceRpc.close.mock.calls).toHaveLength(1);
                await act(async () => {
                    screen.findHostByTestId('board-canvas')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
                    screen.findHostByTestId('board-canvas-horizontal')!.props.onScroll({ nativeEvent: { contentOffset: { x: 4000, y: 0 } } });
                });
                await vi.waitFor(() => expect(machineResourceRpc.open.mock.calls).toHaveLength(3));
                expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(1);
                expect(machineResourceRpc.close.mock.calls).toHaveLength(2);
            }
            await act(async () => { screen.tree.unmount(); });
            await vi.waitFor(() => expect(machineResourceRpc.close.mock.calls).toHaveLength(3));
        }
        await run('eager');
        await run('demanded');
    });

    it('names a missing Channels Resource declaration without dispatching a read', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'fresh-account' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'table', label: 'Channel connections',
            data: { kind: 'resource', resource: { pluginId: 'happier.channels', localId: 'connections-v1' },
                inputSchema: { type: 'object', additionalProperties: false },
                outputSchema: { type: 'object', properties: { connections: { type: 'array', items: {
                    type: 'object', properties: { connectionId: { type: 'string' } }, required: ['connectionId'],
                } } }, required: ['connections'] } },
            rows: ['connections'], columns: [{ label: 'Connection', field: { path: ['connectionId'], type: 'string' } }] } });
        const runtime = { pluginUiProjection: widgetProjectionOf([], {}, {}), pluginBrowserProjection: null,
            phase: 'current' as const, interactionEnabled: true, machineId: null, serverId: account.lifetime.scope.serverId,
            platform: 'web' as const, accountLifetime: account.lifetime };
        const screen = await renderScreen(<DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
            accountLifetime={account.lifetime} isCurrent={account.lifetime.isCurrent} testID="channels-definition" />);
        try {
            expect(JSON.stringify(screen.tree.toJSON())).toContain('plugin_resource_not_found');
            expect(machineResourceRpc.read).not.toHaveBeenCalled();
        } finally { await act(async () => { screen.tree.unmount(); }); }
    });

    it('renders declared typed Resource data and removes the previous viewer bytes on Account retirement', async () => {
        const firstWatch = installLiveResourceRpc();
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } },
            value: { path: [], type: 'number' } } });
        const executionOrigin = widgetExecutionOrigin('acme.composer', 'machine-1');
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app', occurrenceId: 'occurrence-42' }], { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'),
            occurrenceId: 'occurrence-42', executionOrigin } }, { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config',
                contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        const retained = unionPluginUiProjections([{ machineId: 'machine-1', serverId: a.lifetime.scope.serverId,
            projection, phase: 'retainedOffline', interactionEnabled: false }], new Map([['acme.composer', executionOrigin]]));
        expect(Object.values(retained.pluginUiProjection!.resourcesById)).toEqual(expect.arrayContaining([expect.objectContaining({ id: RESOURCE_ID })]));
        if (document.root.kind !== 'metric') throw new Error('Expected metric');
        const foreign = unionPluginUiProjections([{ machineId: 'machine-1', serverId: 'other-home',
            projection, phase: 'current', interactionEnabled: true }], new Map());
        // Local declarative bodies need no unique AppShell scope, but each live
        // node still denies an origin from another Home before opening a read.
        expect(resolveDeclarativeDataResourceBinding({ projection: foreign.pluginUiProjection, input: {},
            machineId: null, serverId: null, accountLifetime: a.lifetime, sessionId: 'session-1',
            isCurrent: a.lifetime.isCurrent }, document.root)).toMatchObject({ ok: false, errorCode: 'plugin_resource_admission_unavailable' });
        expect(resolveDeclarativeDataResourceBinding({ projection: retained.pluginUiProjection, input: {},
            machineId: 'machine-1', serverId: a.lifetime.scope.serverId, accountLifetime: a.lifetime,
            sessionId: 'session-1', isCurrent: a.lifetime.isCurrent, requireReadAuthority: true }, document.root)).toMatchObject({ ok: false, errorCode: 'plugin_resource_admission_unavailable' });
        const unselected = unionPluginUiProjections([{ machineId: 'machine-1', serverId: a.lifetime.scope.serverId,
            projection, phase: 'current', interactionEnabled: true }], new Map());
        // A descriptive union row cannot borrow the caller's ambient machine authority.
        expect(resolveDeclarativeDataResourceBinding({ projection: unselected.pluginUiProjection, input: {},
            machineId: 'machine-1', serverId: a.lifetime.scope.serverId, accountLifetime: a.lifetime,
            sessionId: 'session-1', isCurrent: a.lifetime.isCurrent }, document.root)).toMatchObject({ ok: false, errorCode: 'plugin_resource_admission_unavailable' });
        const renderA = (pluginUiProjection: typeof projection) => <DeclarativeWidgetDocument document={document} input={{}}
            runtime={{ ...runtime, pluginUiProjection }} accountLifetime={a.lifetime} sessionId="session-1"
            isCurrent={a.lifetime.isCurrent} testID="typed-a" />;
        // Another origin can keep AppShell's coarse state current. Demand for
        // this source must still follow its own exact retained-offline origin.
        const screenA = await renderScreen(renderA(retained.pluginUiProjection!));
        let screenB: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            expect(machineResourceRpc.read).not.toHaveBeenCalled();
            await act(async () => { screenA.tree.update(renderA(projection)); });
            await vi.waitFor(() => { expect(JSON.stringify(screenA.tree.toJSON())).toContain('"1"'); });
            expect(machineResourceRpc.read.mock.calls[0]?.[1]).toMatchObject({ resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                context: { kind: 'session', sessionId: 'session-1' }, expectedCallerOccurrenceId: 'occurrence-42' });
            await act(async () => { a.retire(); });
            const b = await createAccountLifetime({ accountId: 'account-b' });
            installLiveResourceRpc({ read: () => ({ ...resourceResponse('b'), result: { ...resourceResponse('b').result, bytesBase64: 'Mg==' } }) });
            await act(async () => {});
            expect(JSON.stringify(screenA.tree.toJSON())).not.toContain('"1"');
            expect(firstWatch.nextSignals.every(signal => signal.aborted)).toBe(true);
            screenB = await renderScreen(<DeclarativeWidgetDocument document={document} input={{}} runtime={{ ...runtime, accountLifetime: b.lifetime }}
                accountLifetime={b.lifetime} sessionId="session-1" isCurrent={b.lifetime.isCurrent} testID="typed-b" />);
            await vi.waitFor(() => { expect(JSON.stringify(screenB!.tree.toJSON())).toContain('"2"'); });
            expect(a.http.writes).toHaveLength(0);
            expect(b.http.writes).toHaveLength(0);
        } finally { await act(async () => { screenA.tree.unmount(); screenB?.tree.unmount(); }); }
    });
    it.each(['transport failure', 'malformed success'] as const)('keeps the same data node and its last good value through %s, says so once and retries', async (failure) => {
        installLiveResourceRpc();
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } },
            value: { path: [], type: 'number' } } });
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }], { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'),
            occurrenceId: 'occurrence-42' } }, { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config',
                contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        const captureSlot = createWidgetSnapshotCaptureSlot();
        const screen = await renderScreen(<WidgetFrame testID="kept-frame" frameStyle="card" placement="home" title="Checks" source="Composer"
            meta="As of today" body={{ kind: 'content', children: <WidgetSnapshotCaptureContext.Provider value={captureSlot}>
                <DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                    accountLifetime={a.lifetime} sessionId="session-1" isCurrent={a.lifetime.isCurrent} testID="kept" />
            </WidgetSnapshotCaptureContext.Provider> }} />);
        const lease = acquirePluginContextualResourceStore(binding(a.lifetime))!;
        try {
            await vi.waitFor(() => { expect(JSON.stringify(screen.tree.toJSON())).toContain('"1"'); });
            const metric = screen.tree.root.findByType(HappierDataMetric);
            expect(screen.tree.root.findAll(node => node.props.testID === 'kept-freshness')).toHaveLength(0);

            let finishRead!: (value: unknown) => void;
            machineResourceRpc.read.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
            let refreshing!: Promise<PluginUiResourceSnapshot>;
            await act(async () => { refreshing = lease.store.getEntry(RESOURCE_ID).refresh(); });
            await vi.waitFor(() => expect(screen.findAllByTestId('kept-frame.refreshing').length).toBeGreaterThan(0));
            expect(screen.tree.root.findByType(HappierDataMetric)).toBe(metric);
            expect(screen.findAllByTestId('kept-frame.refreshing').map(node => node.props.accessibilityLabel))
                .toContain(t('widgetDefinition.refreshing'));
            expect(screen.getTextContent()).toContain('Composer');
            await act(async () => {
                finishRead(failure === 'transport failure'
                    ? { supported: true, result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } }
                    : { ...resourceResponse('b'), result: { ...resourceResponse('b').result, bytesBase64: 'Indyb25nIg==' } });
                await refreshing;
            });
            expect(screen.findAllByTestId('kept-frame.refreshing')).toHaveLength(0);
            await vi.waitFor(() => { expect(screen.tree.root.findAll(node => node.props.testID === 'kept-freshness-action').length).toBeGreaterThan(0); });
            // The retained value stays at full strength in the very same component: no skeleton, no remount.
            expect(screen.tree.root.findByType(HappierDataMetric)).toBe(metric);
            expect(JSON.stringify(screen.tree.toJSON())).toContain('"1"');
            expect(screen.tree.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'kept-freshness')).toHaveLength(1);
            expect(captureSlot.capture()).toMatchObject({ current: false, digests: [`sha256:${'a'.repeat(64)}`] });
            expect([...captureSlot.capture()!.frozenByPath.values()]).toMatchObject([{ data: { kind: 'value', value: 1 } }]);

            machineResourceRpc.read.mockResolvedValue({ ...resourceResponse('c'), result: { ...resourceResponse('c').result, bytesBase64: 'Mw==' } });
            const retry = screen.tree.root.findAll(node => node.props.testID === 'kept-freshness-action')[0]!;
            await act(async () => { retry.props.onPress(); });
            await vi.waitFor(() => { expect(JSON.stringify(screen.tree.toJSON())).toContain('"3"'); });
            expect(screen.tree.root.findAll(node => node.props.testID === 'kept-freshness')).toHaveLength(0);
            expect(screen.tree.root.findByType(HappierDataMetric)).toBe(metric);
        } finally { lease.dispose(); await act(async () => { screen.tree.unmount(); }); }
    });

    it('draws a data node\u2019s own loading shape while its first read is in flight, then its data', async () => {
        installLiveResourceRpc();
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } },
            value: { path: [], type: 'number' } } });
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }],
            { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'), occurrenceId: 'occurrence-42' } },
            { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        let finishRead!: (value: unknown) => void;
        machineResourceRpc.read.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
        const screen = await renderScreen(<DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
            accountLifetime={a.lifetime} sessionId="session-1" isCurrent={a.lifetime.isCurrent} testID="first" />);
        try {
            await vi.waitFor(() => expect(screen.findAllByTestId('first-data-loading').length).toBeGreaterThan(0));
            // The metric itself holds its lines, never a generic list of placeholder rows.
            expect(screen.tree.root.findByType(HappierDataMetric).props).toMatchObject({ label: 'Checks', pending: true });
            await act(async () => { finishRead(resourceResponse('a')); });
            await vi.waitFor(() => { expect(JSON.stringify(screen.tree.toJSON())).toContain('"1"'); });
            expect(screen.findAllByTestId('first-data-loading')).toHaveLength(0);
            expect(screen.tree.root.findByType(HappierDataMetric).props.pending).toBeUndefined();
        } finally { await act(async () => { screen.tree.unmount(); }); }
    });

    it('refreshes a Resource that failed before its first widget snapshot preview', async () => {
        installLiveResourceRpc();
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } },
            value: { path: [], type: 'number' } } });
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }],
            { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'), occurrenceId: 'occurrence-42' } },
            { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        machineResourceRpc.read.mockResolvedValue({ supported: true,
            result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } });
        const captureSlot = createWidgetSnapshotCaptureSlot();
        const renderWidget = (showConfirm: boolean) => <>
            <WidgetSnapshotCaptureContext.Provider value={captureSlot}>
                <DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                    accountLifetime={a.lifetime} sessionId="session-1" isCurrent={a.lifetime.isCurrent} testID="first-read-widget" />
            </WidgetSnapshotCaptureContext.Provider>
            {showConfirm ? <WidgetSnapshotConfirmPanel surface={{ ...a.lifetime.scope, owner: { kind: 'sessionBoard', sessionId: 'session-1' } }}
                title="Checks" sourceLabel="Composer" capture={captureSlot.capture} watch={captureSlot.watch}
                onCancel={() => {}} onDone={() => {}} testID="first-read-confirm" /> : null}
        </>;
        const screen = await renderScreen(renderWidget(false));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('first-read-widget-data')).not.toBeNull());
            await screen.update(renderWidget(true));
            expect(screen.findByTestId('first-read-confirm.primary')?.props.disabled).toBe(true);
            expect(screen.findByTestId('first-read-confirm.preview')).toBeNull();
            expect(screen.findByTestId('first-read-widget-freshness')).toBeNull();
            expect(captureSlot.capture()?.digests).toEqual([]);

            const reads = machineResourceRpc.read.mock.calls.length;
            machineResourceRpc.read.mockResolvedValue({ ...resourceResponse('c'),
                result: { ...resourceResponse('c').result, bytesBase64: 'Mw==' } });
            await screen.pressByTestIdAsync('first-read-confirm.refresh');
            await vi.waitFor(() => expect(machineResourceRpc.read).toHaveBeenCalledTimes(reads + 1));
            await vi.waitFor(() => expect(screen.findByTestId('first-read-confirm.preview')).not.toBeNull());
            expect(screen.findByTestId('first-read-confirm.primary')?.props.disabled).toBe(false);
            expect(captureSlot.capture()?.frozenByPath.values().next().value).toMatchObject({ data: { kind: 'value', value: 3 } });
        } finally { await act(async () => { screen.tree.unmount(); }); }
    });

    it('removes private typed content on server authority loss before the local projection retires', async () => {
        installLiveResourceRpc();
        const a = await createAccountLifetime({ accountId: 'account-a' });
        const document = PluginDeclarativeDocumentV1Schema.parse({ version: 1, root: { kind: 'metric', label: 'Checks',
            data: { kind: 'resource', resource: { pluginId: 'acme.composer', localId: RESOURCE_ID },
                inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'number' } },
            value: { path: [], type: 'number' } } });
        const projection = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }],
            { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'), occurrenceId: 'occurrence-42' } },
            { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope: 'session' } });
        const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
            interactionEnabled: true, machineId: 'machine-1', serverId: a.lifetime.scope.serverId, platform: 'web' as const, accountLifetime: a.lifetime };
        const captureSlot = createWidgetSnapshotCaptureSlot();
        let previewOpen = false;
        const renderDocument = (sessionId: string) => <><WidgetFrame testID="private-frame" frameStyle="card" placement="home" title="Checks"
            body={{ kind: 'content', children: <WidgetSnapshotCaptureContext.Provider value={captureSlot}>
                <DeclarativeWidgetDocument document={document} input={{}} runtime={runtime}
                    accountLifetime={a.lifetime} sessionId={sessionId} isCurrent={a.lifetime.isCurrent} testID="private-data" />
            </WidgetSnapshotCaptureContext.Provider> }} />
            {previewOpen ? <WidgetSnapshotConfirmPanel surface={{ ...a.lifetime.scope, owner: { kind: 'sessionBoard', sessionId: 'session-1' } }}
                title="Checks" sourceLabel="Private checks" capture={captureSlot.capture} watch={captureSlot.watch}
                onCancel={() => {}} onDone={() => {}} testID="private-preview" /> : null}</>;
        const screen = await renderScreen(renderDocument('session-1'));
        const lease = acquirePluginContextualResourceStore(binding(a.lifetime))!;
        try {
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(1));
            previewOpen = true;
            await screen.update(renderDocument('session-1'));
            expect(screen.findByTestId('private-preview.preview')).not.toBeNull();
            // The contextual adapter exposes this exact daemon refusal code;
            // the Account and local declaration remain current.
            machineResourceRpc.read.mockResolvedValue({ supported: true,
                result: { ok: false, reason: 'unavailable', code: 'plugin_resource_session_access_unavailable' } });
            await act(async () => { await lease.store.getEntry(RESOURCE_ID).refresh(); });
            expect(a.lifetime.isCurrent()).toBe(true);
            expect(screen.findByTestId('private-preview.preview')).toBeNull();
            expect(screen.findByTestId('private-preview.primary')!.props.disabled).toBe(true);
            expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(0);
            expect(screen.findAllByTestId('private-frame').length).toBeGreaterThan(0);
            expect(captureSlot.capture()?.frozenByPath.size).toBe(0);
            expect(captureSlot.capture()?.digests).toEqual([]);

            machineResourceRpc.read.mockResolvedValue(resourceResponse('c'));
            await act(async () => { await lease.store.getEntry(RESOURCE_ID).refresh(); });
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(HappierDataMetric)).toHaveLength(1));
            // A recovered source does not silently replace the withdrawn frozen preview.
            expect(screen.findByTestId('private-preview.preview')).toBeNull();
            await screen.pressByTestIdAsync('private-preview.refresh');
            await vi.waitFor(() => expect(screen.findByTestId('private-preview.preview')).not.toBeNull());
            // An exact Session identity change must also clear validated LKG
            // immediately, before the new authority's first read settles.
            machineResourceRpc.read.mockImplementation(() => new Promise(() => {}));
            await act(async () => { screen.tree.update(renderDocument('session-2')); });
            expect(screen.findByTestId('private-preview.preview')).toBeNull();
            expect(screen.findByTestId('private-preview.primary')!.props.disabled).toBe(true);
            const loadingMetric = screen.tree.root.findByType(HappierDataMetric);
            expect(loadingMetric.props.pending).toBe(true);
            expect(loadingMetric.props.value).toBe('');
            expect(captureSlot.capture()?.frozenByPath.size).toBe(0);
        } finally { lease.dispose(); await act(async () => { screen.tree.unmount(); }); }
    });
    it('refreshes an actual Home instance through the public Action front door and reports real Resource failure', async () => {
        installLiveResourceRpc({ read: call => resourceResponse(call === 1 ? 'a' : 'b') });
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const instance = { v: 1 as const, id: 'configured-widget', definition: { kind: 'installed' as const,
            surface: { pluginId: 'acme.composer', localId: 'widget' } }, bindings: {} };
        account.http.seed({ v: 1, items: [{ kind: 'widget', instance }], order: [instance.id], hidden: [] });
        const resources = { [buildQualifiedPluginContributionKey({ pluginId: 'acme.composer', localId: RESOURCE_ID })]: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config' as const,
            contentType: 'application/json', scope: 'global' as const } };
        const executionOrigin = widgetExecutionOrigin('acme.composer', 'machine-1');
        const model = widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app',
            occurrenceId: 'occurrence-42', resources: [{ pluginId: 'acme.composer', localId: RESOURCE_ID }] }],
            { 'acme.composer': { ...widgetInstalledPackage('acme.composer', 'Composer'), occurrenceId: 'occurrence-42', executionOrigin } }, resources);
        const projected = unionPluginUiProjections([{ machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            projection: model, phase: 'current', interactionEnabled: true }], new Map([['acme.composer', executionOrigin]]));
        const store = createPluginDeclaredResourceStore({ ...binding(account.lifetime), resourcesById: model.resourcesById,
            resourceDeclarationsComplete: true })!;
        const entry = store.getEntry(RESOURCE_ID);
        const release = entry.subscribe(() => {}, false);
        await vi.waitFor(() => { expect(entry.getSnapshot().digest).toBe(`sha256:${'a'.repeat(64)}`); });
        let tree: renderer.ReactTestRenderer | null = null;
        try {
            await act(async () => { tree = renderer.create(<AppShellPluginUiProjectionValueProvider value={{ ...projected,
                pluginBrowserProjection: null, platform: 'web', accountLifetime: account.lifetime, clientExecutableActivation: { status: 'ready' },
                reloadClientExecutables() {}, reloadConnectedAccountProjection() {} }}><></></AppShellPluginUiProjectionValueProvider>); });
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const ref = { surface: { ...account.lifetime.scope, owner: { kind: 'home' as const } }, instanceId: instance.id };
            const context = { serverId: account.lifetime.scope.serverId, expectedAccountId: 'account-a', surface: 'ui' as const };
            expect(await executor.execute('widgets.item.refresh', { ref }, context)).toEqual({ ok: true, result: { ref, status: 'refreshed' } });
            expect(entry.getSnapshot().digest).toBe(`sha256:${'b'.repeat(64)}`);
            machineResourceRpc.read.mockResolvedValue({ supported: true, result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } });
            expect(await executor.execute('widgets.item.refresh', { ref }, context)).toMatchObject({ ok: false, errorCode: 'plugin_resource_unavailable' });
            expect(entry.getSnapshot().error?.code).toBe('plugin_resource_unavailable');
            expect(account.http.writes).toHaveLength(0);
        } finally { await act(async () => { tree?.unmount(); }); release(); store.dispose(); }
    });
    it.each([['shared', 'snapshot'], ['shared', 'live'], ['fallback', 'snapshot'], ['fallback', 'live']] as const)('reports native %s %s Resource refresh in the retained frame through the generated surface provider without extra demand or publishing its store', async (owner, mode) => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const lease = owner === 'shared' ? acquirePluginContextualResourceStore(binding(account.lifetime)) : null;
        const entry = lease?.store.getEntry(RESOURCE_ID);
        const release = entry?.subscribe(() => {}, false);
        if (entry) await vi.waitFor(() => { expect(entry.getSnapshot().digest).toBeDefined(); });
        const requestSurface = { pluginId: 'acme.composer', contributionId: 'widget', surfaceId: 'widget-native',
            placement: 'appSurface' as const, platform: 'ios' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [] };
        // Ordinary transport is for a publication that has not arrived, not a
        // complete publication containing an invalid pathless/scopeless row.
        const projected = owner === 'shared' ? widgetProjectionOf([{ pluginId: 'acme.composer', localId: 'widget', target: 'app' }],
            { 'acme.composer': widgetInstalledPackage('acme.composer', 'Composer') },
            { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config',
                contentType: 'application/json', scope: 'session' } }) : undefined;
        const controller = createBoundPluginSurfaceController({ facts: { ...requestSurface,
            accountLifetime: account.lifetime, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            sessionId: 'session-1', occurrenceId: 'occurrence-42',
            resourceCapability: { readable: true, dynamic: true }, pluginUiProjection: projected,
            interactionEnabled: true, daemonInteractionEnabled: true } });
        // The mounted facade includes both shared declarations and its ordinary fallback transport.
        expect(controller.resourceStore).toBeDefined();
        const host = controller.hostApi;
        const surface = createPluginSurfaceContextFixture();
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface, requestSurface,
            handleRequest: host.handleRequest, installedMethods: host.installedMethods });
        let snapshot: PluginUiResourceSnapshot | null = null;
        const readSnapshot = (): PluginUiResourceSnapshot | null => snapshot;
        let refresh: (options?: Readonly<{ supersede?: boolean }>) => void = () => {};
        let privateStore: unknown;
        const useResource = mode === 'live' ? useLivePluginResource : usePluginResource;
        function NativeResourceBody() {
            const resource = useResource(RESOURCE_ID);
            snapshot = resource.resource;
            refresh = resource.refresh;
            return <Text>{snapshot.digest}</Text>;
        }
        const renderSurface = defineUiSurface(context => {
            privateStore = Reflect.get(context, 'resourceStore');
            return <NativeResourceBody />;
        });
        const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
        let tree!: renderer.ReactTestRenderer;
        try {
            await act(async () => { tree = renderer.create(<WidgetFrame testID="native-frame" frameStyle="card" placement="board"
                title="Native checks" source="Composer" meta="As of today" body={{ kind: 'content', children: <PluginReactNativeSurface surfaceId="widget-native"
                decision={{ state: 'load', reason: 'compatible', diagnostics: [] }}
                module={{ renderSurface: context => {
                    const result = renderSurface(context);
                    if (result === null || React.isValidElement(result)) return result;
                    throw new Error('Expected a React element from the native surface boundary');
                } }} interactionEnabled
                privateHostBindings={{ resourceStore: controller.resourceStore, resourceStoreGeneration: 'occurrence-42',
                    accountLifetime: { isCurrent: account.lifetime.isCurrent, onRetire: account.lifetime.onRetire } }}
                renderContext={{ plugin: { id: 'acme.composer', version: '1.0.0' },
                    surface, hostApi: adapter.api, signal: new AbortController().signal }} /> }} />); });
            await vi.waitFor(() => { expect(snapshot?.digest).toBe(`sha256:${'a'.repeat(64)}`); });
            if (mode === 'live') await vi.waitFor(() => { expect(snapshot).toMatchObject({ subscription: 'live', pending: 'idle' }); });
            expect(privateStore).toBeUndefined();
            if (mode === 'snapshot') expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
            const baselineReads = machineResourceRpc.read.mock.calls.length;
            const body = tree.root.findByType(NativeResourceBody);
            let finishRead = (_value: ReturnType<typeof resourceResponse>) => {};
            machineResourceRpc.read.mockImplementationOnce(() => new Promise<ReturnType<typeof resourceResponse>>(resolve => { finishRead = resolve; }));
            await act(async () => { refresh(); });
            await vi.waitFor(() => { expect(tree!.root.findAll(node => node.props.testID === 'native-frame.refreshing').length).toBeGreaterThan(0); });
            expect(readSnapshot()?.digest).toBe(`sha256:${'a'.repeat(64)}`);
            expect(tree.root.findByType(NativeResourceBody)).toBe(body);
            expect(tree.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'native-frame.refreshing')
                .map(node => node.props.accessibilityLabel)).toContain(t('widgetDefinition.refreshing'));
            expect(JSON.stringify(tree.toJSON())).toContain('Composer');
            machineResourceRpc.read.mockResolvedValueOnce(resourceResponse('b'));
            await act(async () => { refresh(); });
            await vi.waitFor(() => { expect(machineResourceRpc.read).toHaveBeenCalledTimes(baselineReads + 2); });
            await vi.waitFor(() => { expect(snapshot?.digest).toBe(`sha256:${'b'.repeat(64)}`); });
            // A boundary that ignores cancellation must not replace the recovery result later.
            await act(async () => { finishRead(resourceResponse('c')); });
            expect(readSnapshot()?.digest).toBe(`sha256:${'b'.repeat(64)}`);
            expect(tree.root.findAll(node => node.props.testID === 'native-frame.refreshing')).toHaveLength(0);
            expect(tree.root.findByType(NativeResourceBody)).toBe(body);
            expect(machineResourceRpc.read).toHaveBeenCalledTimes(baselineReads + 2);
            expect(machineResourceRpc.open).toHaveBeenCalledTimes(mode === 'live' ? 1 : 0);
        } finally { await act(async () => { tree?.unmount(); }); adapter.dispose(); controller.dispose(); release?.(); lease?.dispose(); }
    });
    it('shows a native Account Resource in its widget frame while the Machine is offline', async () => {
        installLiveResourceRpc();
        const harness = await createPortableAccountResourceHarness({
            read: () => JSON.stringify({ status: 'Linked pull request ready' }), observe: () => ({ dispose() {} }),
        });
        const store = createPluginDeclaredResourceStore({ ...harness.input, resourcesById: {
            ...harness.input.resourcesById, machine: { id: 'machine-status', pluginId: harness.pluginId,
                resourceKind: 'config', contentType: 'application/json', scope: 'session' },
        } })!;
        const surface = createPluginSurfaceContextFixture({ machineConnectionPending: false, machineExecutionReady: false });
        const requestSurface = { pluginId: harness.pluginId, contributionId: 'widget', surfaceId: 'widget-native',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [] };
        const controller = createBoundPluginSurfaceController({ facts: { ...requestSurface,
            accountLifetime: harness.account.lifetime, machineId: null, serverId: harness.input.serverId,
            sessionId: harness.input.sessionId, occurrenceId: harness.input.expectedCallerOccurrenceId,
            resourceCapability: { readable: true, dynamic: true }, interactionEnabled: true, daemonInteractionEnabled: false } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: controller.hostApi.handleRequest, installedMethods: controller.hostApi.installedMethods });
        function NativeBody() {
            const account = useLivePluginResource('status').resource;
            const machine = useLivePluginResource('machine-status').resource;
            return <><Text>{account.value ? 'Linked pull request ready' : 'Linked pull request unavailable'}</Text>
                <Text>{machine.value ? 'Machine result ready' : 'Machine result unavailable'}</Text></>;
        }
        const renderSurface = defineUiSurface(() => <NativeBody />);
        const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
        let tree: renderer.ReactTestRenderer | undefined;
        try {
            await act(async () => { tree = renderer.create(<WidgetFrame testID="native-frame" frameStyle="card" placement="board"
                title="Native checks" source="Composer" body={{ kind: 'content', children: <PluginReactNativeSurface surfaceId="widget-native"
                decision={{ state: 'load', reason: 'compatible', diagnostics: [] }}
                module={{ renderSurface: context => {
                    const result = renderSurface(context);
                    if (result === null || React.isValidElement(result)) return result;
                    throw new Error('Expected a React element from the native surface boundary');
                } }} interactionEnabled
                privateHostBindings={{ resourceStore: store, resourceStoreGeneration: harness.input.expectedCallerOccurrenceId,
                    accountLifetime: harness.account.lifetime }}
                renderContext={{ plugin: { id: harness.pluginId, version: '1.0.0' },
                    surface, hostApi: adapter.api, signal: new AbortController().signal }} /> }} />); });
            await vi.waitFor(() => {
                const rendered = JSON.stringify(tree?.toJSON());
                expect(rendered).toContain('Linked pull request ready');
                expect(rendered).toContain('Machine result unavailable');
            });
            expect(machineResourceRpc.read).not.toHaveBeenCalled();
        } finally {
            await act(async () => { tree?.unmount(); });
            adapter.dispose();
            controller.dispose();
            store.dispose();
            await harness.dispose();
        }
    });
    it('does not bind shared transport to its first Action invocation signal', async () => {
        const rpc = installLiveResourceRpc({ read: call => resourceResponse(call === 1 ? 'a' : 'b') });
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const signal = new AbortController();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const action = await captureLazyActionAccountContext(account.lifetime.scope.serverId, signal.signal);
        if (!action.accountLifetime) throw new Error('Expected real Action lifetime');
        const actionLease = acquirePluginContextualResourceStore(binding(action.accountLifetime))!;
        const entry = actionLease.store.getEntry(RESOURCE_ID);
        const releaseAction = entry.subscribe(() => {}, true);
        await vi.waitFor(() => { expect(entry.getSnapshot().digest).toBe(`sha256:${'a'.repeat(64)}`); });
        const mountLease = acquirePluginContextualResourceStore(binding(account.lifetime))!;
        const mounted = mountLease.store.getEntry(RESOURCE_ID);
        const releaseMount = mounted.subscribe(() => {}, true);
        try {
            signal.abort(); action.dispose(); releaseAction(); actionLease.dispose();
            expect(rpc.nextSignals[0]?.aborted).toBe(false);
            expect((await mounted.refresh()).digest).toBe(`sha256:${'b'.repeat(64)}`);
            account.retire();
            expect(mounted.getSnapshot().value).toBeUndefined();
        } finally { releaseAction(); actionLease.dispose(); releaseMount(); mountLease.dispose(); action.dispose(); }
    });
    it('keeps a producer-complete empty Resource namespace closed without ordinary transport', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        const store = createPluginDeclaredResourceStore({ ...exactBinding, resourcesById: {},
            resourceDeclarationsComplete: true,
            createFallbackStore: () => createPluginUiResourceStore({ pluginId: exactBinding.pluginId,
                accountLifetime: account.lifetime, client: createPluginContextualResourceReadClient({
                    pluginId: exactBinding.pluginId, resource: exactBinding, isCurrent: account.lifetime.isCurrent,
                }) }),
        })!;
        try {
            const result = await store.getEntry(RESOURCE_ID).refresh();
            expect(result.error?.code).toBe('plugin_resource_not_found');
            expect(result.value).toBeUndefined();
            expect(machineResourceRpc.read).not.toHaveBeenCalled();
        } finally { store.dispose(); }
    });

    it('retains ordinary Resource transport until declared scope arrives, then fences it through withdrawal', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        let resourcesById: import('@/sync/domains/plugins/ui/projection').PluginUiProjectionModel['resourcesById'] = {};
        let resourceDeclarationsComplete = false;
        const store = createPluginDeclaredResourceStore({ ...exactBinding,
            get resourcesById() { return resourcesById; },
            get resourceDeclarationsComplete() { return resourceDeclarationsComplete; },
            createFallbackStore: () => createPluginUiResourceStore({
                pluginId: exactBinding.pluginId, accountLifetime: account.lifetime,
                client: createPluginContextualResourceReadClient({ pluginId: exactBinding.pluginId,
                    resource: exactBinding, isCurrent: account.lifetime.isCurrent }),
            }),
        })!;
        try {
            const ordinary = store.getEntry(RESOURCE_ID);
            expect((await ordinary.refresh()).value).toBeDefined();
            resourceDeclarationsComplete = true;
            resourcesById = { state: { id: RESOURCE_ID, pluginId: exactBinding.pluginId,
                resourceKind: 'config', scope: 'global' } };
            expect(ordinary.getSnapshot().value).toBeUndefined();
            const scoped = store.getEntry(RESOURCE_ID);
            expect(scoped).not.toBe(ordinary);
            expect((await scoped.refresh()).value).toBeDefined();
            expect(machineResourceRpc.read).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({ context: { kind: 'global' } }));
            resourcesById = {};
            expect(store.getEntry(RESOURCE_ID).getSnapshot().error?.code).toBe('plugin_resource_not_found');
            expect(store.getEntry(RESOURCE_ID).getSnapshot().value).toBeUndefined();
            expect(scoped.getSnapshot().value).toBeUndefined();
            expect((await ordinary.refresh()).value).toBeUndefined();
        } finally { store.dispose(); }
    });

    it('revalidates cached protocol Resource authority after the read yields', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        let resourcesById: import('@/sync/domains/plugins/ui/projection').PluginUiProjectionModel['resourcesById'] = {
            state: { id: RESOURCE_ID, pluginId: exactBinding.pluginId, resourceKind: 'config', scope: 'global' },
        };
        const store = createPluginDeclaredResourceStore({ ...exactBinding, resourceDeclarationsComplete: true,
            get resourcesById() { return resourcesById; } })!;
        try {
            expect((await store.getEntry(RESOURCE_ID).refresh()).value).toBeDefined();
            const read = createPluginSurfaceResourceReadHandler({ pluginId: exactBinding.pluginId,
                resource: { ...exactBinding, store }, isCurrent: account.lifetime.isCurrent });
            const pending = read({ requestId: 'withdraw-cached-read', method: 'readResource', payload: { resource: RESOURCE_ID } });
            resourcesById = {};
            await expect(pending).resolves.toMatchObject({ code: 'plugin_resource_not_found', diagnostics: [] });
        } finally { store.dispose(); }
    });

    it('establishes an ordinary protocol watch without an initial push and retires it on scoped admission', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        let resourcesById: import('@/sync/domains/plugins/ui/projection').PluginUiProjectionModel['resourcesById'] = {};
        let resourceDeclarationsComplete = false;
        const store = createPluginDeclaredResourceStore({ ...exactBinding, get resourcesById() { return resourcesById; },
            get resourceDeclarationsComplete() { return resourceDeclarationsComplete; },
            createFallbackStore: () => createPluginUiResourceStore({ pluginId: exactBinding.pluginId,
                accountLifetime: account.lifetime, client: {
                    ...createPluginContextualResourceReadClient({ pluginId: exactBinding.pluginId,
                        resource: exactBinding, isCurrent: account.lifetime.isCurrent }),
                    ...createPluginContextualResourceWatchClient({ pluginId: exactBinding.pluginId,
                        resource: exactBinding, subscriptionIdPrefix: 'ordinary-transition', isCurrent: account.lifetime.isCurrent }),
                } }),
        })!;
        const events: unknown[] = [];
        const handlers = createPluginSurfaceResourceWatchHandlers({ pluginId: exactBinding.pluginId,
            resource: { ...exactBinding, store }, deliver: event => { events.push(event); }, isCurrent: account.lifetime.isCurrent });
        try {
            await expect(handlers.watchResource({ requestId: 'ordinary-transition', method: 'watchResource',
                payload: { subscriptionId: 'ordinary-transition', resource: RESOURCE_ID } })).resolves.toMatchObject({ digest: `sha256:${'a'.repeat(64)}` });
            await vi.waitFor(() => expect(rpc.nextSignals).toHaveLength(1));
            expect(events).toEqual([]);
            resourceDeclarationsComplete = true;
            resourcesById = { state: { id: RESOURCE_ID, pluginId: exactBinding.pluginId, resourceKind: 'config', scope: 'global' } };
            store.reconcile();
            expect(events).toEqual([expect.objectContaining({ kind: 'error', diagnostics: ['plugin_resource_not_found'] })]);
            expect(rpc.nextSignals[0]?.aborted).toBe(true);
        } finally { handlers.dispose(); store.dispose(); }
    });

    it('keeps ordinary protocol work single-owned and fences its namespace admission in place', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const requestSurface = { pluginId: 'acme.composer', contributionId: 'widget', surfaceId: 'widget-native',
            placement: 'appSurface' as const, platform: 'ios' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [] };
        let projection = normalizePluginInstalledUiDeclarations({}, 'ios', widgetInstalledPackage('acme.composer', 'Composer'));
        const controller = createBoundPluginSurfaceController({ facts: { ...requestSurface,
            accountLifetime: account.lifetime, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            sessionId: 'session-1', occurrenceId: 'occurrence-42',
            resourceCapability: { readable: true, dynamic: true }, pluginUiProjection: projection,
            readActionInputFacts: () => ({ pluginUiProjection: projection }),
            interactionEnabled: true, daemonInteractionEnabled: true } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture(),
            requestSurface, handleRequest: controller.hostApi.handleRequest,
            installedMethods: controller.hostApi.installedMethods });
        const events: unknown[] = [];
        const release = controller.subscribeResourceInvalidations(event => { events.push(event); adapter.publishResourceSubscriptionEvent(event); });
        let finishRead = (_result: ReturnType<typeof resourceResponse>) => {};
        let subscription: Awaited<ReturnType<typeof adapter.api.watchResource>> | undefined;
        try {
            subscription = await adapter.api.watchResource(RESOURCE_ID, () => {});
            await vi.waitFor(() => expect(rpc.nextSignals).toHaveLength(1));
            // The public guest store, not watch admission, owns baseline reads.
            expect(machineResourceRpc.read).not.toHaveBeenCalled();
            machineResourceRpc.read.mockImplementationOnce(() => new Promise<ReturnType<typeof resourceResponse>>(resolve => { finishRead = resolve; }));
            const pending = adapter.api.readResource(RESOURCE_ID);
            await vi.waitFor(() => expect(machineResourceRpc.read).toHaveBeenCalledTimes(1));
            projection = widgetProjectionOf([], { 'acme.composer': widgetInstalledPackage('acme.composer', 'Composer') },
                { state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', scope: 'global' } });
            controller.updateMountedBindings?.({});
            expect(events).toEqual([expect.objectContaining({ kind: 'error', diagnostics: ['plugin_resource_not_found'] })]);
            expect(rpc.nextSignals[0]?.aborted).toBe(true);
            finishRead(resourceResponse('a'));
            await expect(pending).rejects.toMatchObject({ code: 'unavailable', diagnostics: [{ code: 'plugin_resource_aborted' }] });
            projection = { ...projection, resourcesById: {} };
            controller.updateMountedBindings?.({});
            await expect(adapter.api.watchResource(RESOURCE_ID, () => {})).rejects.toMatchObject({ code: 'plugin_resource_not_found', diagnostics: [{ code: 'plugin_resource_not_found' }] });
        } finally { finishRead(resourceResponse('a')); subscription?.dispose(); release(); adapter.dispose(); controller.dispose(); }
    });

    it('withdraws a mounted declaration without exposing another consumer\'s retained shared bytes', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const declaration = { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config' as const,
            scope: 'global' as const };
        let resourcesById: import('@/sync/domains/plugins/ui/projection').PluginUiProjectionModel['resourcesById'] = { state: declaration };
        const base = { ...binding(account.lifetime), sessionId: 'session-1', resourceDeclarationsComplete: true,
            get resourcesById() { return resourcesById; } };
        const store = createPluginDeclaredResourceStore(base)!;
        const other = createPluginDeclaredResourceStore({ ...base, resourcesById })!;
        const retained = store.getEntry(RESOURCE_ID);
        const shared = other.getEntry(RESOURCE_ID);
        const decode = vi.fn((content: NonNullable<PluginUiResourceSnapshot['value']>) => new TextDecoder().decode(content.bytes));
        const projection: PluginUiResourceValueProjection<string> = { decode };
        const selected = retained.select(projection, snapshot => snapshot.value);
        const selectedOther = shared.select(projection, snapshot => snapshot.value);
        const changes = vi.fn();
        const releaseSelected = selected.subscribe(changes, false);
        const release = retained.subscribe(() => {}, false);
        const releaseOther = shared.subscribe(() => {}, false);
        try {
            await vi.waitFor(() => expect(retained.getSnapshot().value).toBeDefined());
            expect(selected.getSnapshot()).toBe('1');
            expect(selectedOther.getSnapshot()).toBe('1');
            expect(decode).toHaveBeenCalledTimes(1);
            changes.mockClear();
            resourcesById = {};
            // Rendering can read before committed reconciliation withdraws demand.
            expect(selected.getSnapshot()).toBeUndefined();
            expect(store.getEntry(RESOURCE_ID).getSnapshot().error?.code).toBe('plugin_resource_not_found');
            expect(store.getEntry(RESOURCE_ID).select(projection, snapshot => snapshot.error?.code).getSnapshot()).toBe('plugin_resource_not_found');
            expect(changes).not.toHaveBeenCalled();
            store.reconcile();
            expect(changes).toHaveBeenCalledTimes(1);
            await selected.refresh();
            expect(selected.getSnapshot()).toBeUndefined();
            expect(selectedOther.getSnapshot()).toBe('1');
            expect(store.getEntry(RESOURCE_ID).getSnapshot().value).toBeUndefined();
            expect(retained.getSnapshot().value).toBeUndefined();
            expect((await retained.refresh()).error?.code).toBe('plugin_resource_not_found');
            expect(shared.getSnapshot().value).toBeDefined();
            resourcesById = { state: { ...declaration, scope: 'session' } };
            const replacement = store.getEntry(RESOURCE_ID);
            expect(replacement).not.toBe(retained);
            expect((await replacement.refresh()).value).toBeDefined();
            expect(retained.getSnapshot().value).toBeUndefined();
        } finally { releaseSelected(); release(); releaseOther(); store.dispose(); other.dispose(); }
    });

    it('retires the previous shared binding only when the replacement subscribes', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const declaration = { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config' as const,
            scope: 'global' as const };
        const base = { ...binding(account.lifetime), resourceDeclarationsComplete: true, resourcesById: { state: declaration } };
        const first = createPluginDeclaredResourceStore(base)!;
        const next = createPluginDeclaredResourceStore({ ...base, expectedCallerOccurrenceId: 'replacement' })!;
        const original = first.getEntry(RESOURCE_ID);
        const changes = vi.fn();
        const release = original.subscribe(changes, false);
        try {
            await vi.waitFor(() => expect(original.getSnapshot().value).toBeDefined());
            changes.mockClear();
            const replacement = next.getEntry(RESOURCE_ID);
            expect(replacement.getSnapshot().value).toBeUndefined();
            expect(changes).not.toHaveBeenCalled();
            const releaseReplacement = replacement.subscribe(() => {}, false);
            try {
                expect(changes).toHaveBeenCalledTimes(1);
                expect(original.getSnapshot().value).toBeUndefined();
                await vi.waitFor(() => expect(replacement.getSnapshot().value).toBeDefined());
            } finally { releaseReplacement(); }
        } finally { release(); first.dispose(); next.dispose(); }
    });

    it('shares declared global bytes across app and Session mounts while keeping Session A and B distinct', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const resources = { global: { id: 'global-state', pluginId: 'acme.composer', resourceKind: 'config' as const,
            path: 'global-state', contentType: 'application/json', scope: 'global' as const },
            session: { id: 'session-state', pluginId: 'acme.composer', resourceKind: 'config' as const,
                path: 'session-state', contentType: 'application/json', scope: 'session' as const } };
        const base = { ...binding(account.lifetime), resourcesById: resources, resourceDeclarationsComplete: true };
        const app = createPluginDeclaredResourceStore(base)!;
        const sessionA = createPluginDeclaredResourceStore({ ...base, sessionId: 'session-a' })!;
        const sessionB = createPluginDeclaredResourceStore({ ...base, sessionId: 'session-b' })!;
        try {
            const global = app.getEntry('global-state');
            const release = global.subscribe(() => {}, false);
            await vi.waitFor(() => { expect(global.getSnapshot().digest).toBeDefined(); });
            expect(sessionA.getEntry('global-state').getSnapshot()).toBe(global.getSnapshot());
            expect(sessionB.getEntry('global-state').getSnapshot()).toBe(global.getSnapshot());
            machineResourceRpc.read.mockImplementation(async (_machine: string, options: Readonly<{ context: { kind: string; sessionId?: string } }>) =>
                resourceResponse(options.context.sessionId === 'session-a' ? 'a' : 'b'));
            const a = sessionA.getEntry('session-state');
            const b = sessionB.getEntry('session-state');
            const releaseA = a.subscribe(() => {}, false);
            const releaseB = b.subscribe(() => {}, false);
            await vi.waitFor(() => {
                expect(a.getSnapshot().digest).toBe(`sha256:${'a'.repeat(64)}`);
                expect(b.getSnapshot().digest).toBe(`sha256:${'b'.repeat(64)}`);
            });
            expect((await global.refresh()).digest).toBe(`sha256:${'b'.repeat(64)}`);
            expect(sessionA.getEntry('global-state').getSnapshot().digest).toBe(`sha256:${'b'.repeat(64)}`);
            expect(sessionB.getEntry('global-state').getSnapshot().digest).toBe(`sha256:${'b'.repeat(64)}`);
            expect(app.getEntry('session-state').getSnapshot().error?.code).toBe('plugin_resource_context_unavailable');
            expect(app.getEntry('session-state').getSnapshot().value).toBeUndefined();
            expect(app.getEntry('undeclared').getSnapshot().error?.code).toBe('plugin_resource_not_found');
            expect(app.getEntry('undeclared').getSnapshot().value).toBeUndefined();
            release();
            releaseA(); releaseB();
        } finally { app.dispose(); sessionA.dispose(); sessionB.dispose(); }
    });
    it('shares completed refresh bytes through the mounted read/watch IPC bridge without a second daemon read', async () => {
        installLiveResourceRpc({ read: (call) => resourceResponse(call === 1 ? 'a' : 'b') });
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        const lease = acquirePluginContextualResourceStore(exactBinding)!;
        const entry = lease.store.getEntry(RESOURCE_ID);
        const release = entry.subscribe(() => {}, true);
        await vi.waitFor(() => { expect(entry.getSnapshot().digest).toBe(`sha256:${'a'.repeat(64)}`); });
        const events: unknown[] = [];
        const requestSurface = { pluginId: 'acme.composer', contributionId: 'widget', surfaceId: 'widget-one',
            sessionId: 'session-1', placement: 'sessionPane' as const, platform: 'ios' as const,
            channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            resource: { machineId: exactBinding.machineId, serverId: exactBinding.serverId,
                expectedCallerOccurrenceId: exactBinding.expectedCallerOccurrenceId, context: exactBinding.context, store: lease.store },
            resourceInvalidation: { deliver: (event) => { adapter.publishResourceSubscriptionEvent(event); } },
            isCurrent: account.lifetime.isCurrent });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                destination: { pluginId: 'acme.composer', localId: 'widget' }, container: 'rightPane' },
                target: { kind: 'session', sessionId: 'session-1' } }),
            requestSurface, handleRequest: host.handleRequest,
            installedMethods: host.installedMethods });
        // These are the actual guest Resource stores over the public IPC API,
        // not a substituted watcher/reducer. Only daemon/network is replaced.
        const guests = [1, 2].map(() => createPluginUiResourceStore({
            client: createPluginUiHostApiResourceClient(adapter.api), pluginId: 'acme.composer', accountLifetime: account.lifetime }));
        const guestEntries = guests.map(store => store.getEntry(RESOURCE_ID));
        const guestReleases = guestEntries.map(guest => guest.subscribe(() => {}, true));
        try {
            expect((await adapter.api.readResource(RESOURCE_ID)).digest).toBe(`sha256:${'a'.repeat(64)}`);
            await vi.waitFor(() => { for (const guest of guestEntries) expect(guest.getSnapshot()).toMatchObject({ digest: `sha256:${'a'.repeat(64)}`, pending: 'idle' }); });
            const watch = await adapter.api.watchResource(RESOURCE_ID, (event) => { events.push(event); });
            expect((await entry.refresh()).digest).toBe(`sha256:${'b'.repeat(64)}`);
            await vi.waitFor(() => { expect(events).toContainEqual(expect.objectContaining({ kind: 'invalidated', digest: `sha256:${'b'.repeat(64)}` })); });
            expect((await adapter.api.readResource(RESOURCE_ID)).digest).toBe(`sha256:${'b'.repeat(64)}`);
            await vi.waitFor(() => { for (const guest of guestEntries) expect(guest.getSnapshot()).toMatchObject({ digest: `sha256:${'b'.repeat(64)}`, pending: 'idle' }); });
            expect(machineResourceRpc.read).toHaveBeenCalledTimes(2);
            expect(machineResourceRpc.open).toHaveBeenCalledTimes(1);
            const eventsBeforeSameDigest = events.length;
            await entry.refresh();
            await Promise.resolve();
            expect(events).toHaveLength(eventsBeforeSameDigest);
            expect(machineResourceRpc.read).toHaveBeenCalledTimes(3);
            machineResourceRpc.read.mockResolvedValue({ supported: true, result: { ok: false, reason: 'unavailable', code: 'plugin_resource_unavailable' } });
            expect((await entry.refresh()).error?.code).toBe('plugin_resource_unavailable');
            await vi.waitFor(() => { for (const guest of guestEntries) expect(guest.getSnapshot()).toMatchObject({ pending: 'idle', error: { code: 'unavailable' } }); });
            expect(machineResourceRpc.read).toHaveBeenCalledTimes(4);
            watch.dispose();
            account.retire();
            for (const guest of guestEntries) expect(guest.getSnapshot().value).toBeUndefined();
            await expect(adapter.api.readResource(RESOURCE_ID)).rejects.toMatchObject({ code: 'stale_surface' });
        } finally { guestReleases.forEach(release => release()); guests.forEach(store => store.dispose());
            adapter.dispose(); host.dispose?.(); release(); lease.dispose(); }
    });
    it('keeps only visible panes watching while retained hidden panes keep their snapshots and resume fresh', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const bindings = Array.from({ length: 12 }, (_, index) => Object.freeze({ ...binding(account.lifetime),
            context: Object.freeze({ kind: 'session' as const, sessionId: `session-${index}` }) }));
        const snapshots = new Map<number, PluginUiResourceSnapshot | null>();
        function App(props: Readonly<{ visibleCount: number }>) {
            return <PluginContextualResourceStoreProvider>{bindings.map((exactBinding, index) =>
                <PluginSurfaceFocusEligibilityProvider key={index} active={index === 0} presentationActive={index < props.visibleCount}>
                    <ResourceProbe binding={exactBinding} onSnapshot={(snapshot) => { snapshots.set(index, snapshot); }} />
                </PluginSurfaceFocusEligibilityProvider>)}
            </PluginContextualResourceStoreProvider>;
        }
        let tree: renderer.ReactTestRenderer | null = null;
        try {
            await act(async () => { tree = renderer.create(<App visibleCount={12} />); });
            await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(12); });
            await act(async () => { tree?.update(<App visibleCount={2} />); });
            expect(rpc.nextSignals.filter((signal) => !signal.aborted)).toHaveLength(2);
            await vi.waitFor(() => { expect(machineResourceRpc.close).toHaveBeenCalledTimes(10); });
            expect(snapshots.get(11)?.digest).toBe(`sha256:${'a'.repeat(64)}`);
            const opens = machineResourceRpc.open.mock.calls.length;
            await act(async () => { tree?.update(<App visibleCount={2} />); });
            expect(machineResourceRpc.open.mock.calls.length).toBe(opens);
            await act(async () => { tree?.update(<App visibleCount={3} />); });
            await vi.waitFor(() => { expect(rpc.nextSignals.filter((signal) => !signal.aborted)).toHaveLength(3); });
            expect(machineResourceRpc.open.mock.calls.length).toBe(opens + 1);
        } finally { await act(async () => { tree?.unmount(); }); }
    });
    it('reuses its nearest contextual owner instead of creating a nested Resource store owner', async () => {
        let outerOwner: PluginContextualResourceStoreOwner | null = null;
        let innerOwner: PluginContextualResourceStoreOwner | null = null;

        function OwnerProbe(props: Readonly<{ location: 'outer' | 'inner' }>) {
            const owner = usePluginContextualResourceStoreOwner();
            if (props.location === 'outer') outerOwner = owner;
            else innerOwner = owner;
            return null;
        }

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(
                <PluginContextualResourceStoreProvider>
                    <OwnerProbe location="outer" />
                    <PluginContextualResourceStoreProvider>
                        <OwnerProbe location="inner" />
                    </PluginContextualResourceStoreProvider>
                </PluginContextualResourceStoreProvider>,
            );
        });

        expect(outerOwner).not.toBeNull();
        expect(innerOwner).toBe(outerOwner);

        await act(async () => { tree?.unmount(); });
    });

    it('shares one exact context across independent providers and disposes its real watch only after the final release', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'ab516d49-4112-4459-857e-7560beffb41a' });
        // Ordinary UUID coordinates must fit the actual daemon watch contract;
        // transport identity must not grow with the serialized context.
        const exactBinding = Object.freeze({
            ...binding(account.lifetime),
            machineId: 'fb489c9b-54f3-4093-9055-70c496253d48',
        });
        let first: PluginUiResourceSnapshot | null = null;
        let second: PluginUiResourceSnapshot | null = null;

        function App(props: Readonly<{ showFirst: boolean; showSecond: boolean }>) {
            return (
                <>
                    <PluginContextualResourceStoreProvider>
                        {props.showFirst ? <ResourceProbe binding={exactBinding} onSnapshot={(snapshot) => { first = snapshot; }} /> : null}
                    </PluginContextualResourceStoreProvider>
                    <PluginContextualResourceStoreProvider>
                        {props.showSecond ? <ResourceProbe binding={exactBinding} onSnapshot={(snapshot) => { second = snapshot; }} /> : null}
                    </PluginContextualResourceStoreProvider>
                </>
            );
        }

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(<App showFirst showSecond />);
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => {
            expect(first?.digest).toBe(`sha256:${'a'.repeat(64)}`);
            expect(second?.digest).toBe(`sha256:${'a'.repeat(64)}`);
            expect(first?.error).toBeUndefined();
            expect(first).toMatchObject({ subscription: 'live' });
        });
        await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(1); });
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(1);
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(1);

        await act(async () => {
            tree?.update(<App showFirst showSecond={false} />);
            await Promise.resolve();
        });
        expect(machineResourceRpc.close).not.toHaveBeenCalled();
        expect(rpc.nextSignals[0]?.aborted).toBe(false);

        await act(async () => {
            tree?.update(<App showFirst={false} showSecond={false} />);
            await Promise.resolve();
        });
        expect(rpc.nextSignals[0]?.aborted).toBe(true);
        await vi.waitFor(() => { expect(machineResourceRpc.close).toHaveBeenCalledTimes(1); });

        await act(async () => { tree?.unmount(); });
    });

    it('keeps Account A and B isolated and fences a late A watch event after synchronous retirement', async () => {
        let resolveLateA: ((value: ReturnType<typeof invalidatedResponse>) => void) | null = null;
        let accountASubscriptionId: string | null = null;
        const rpc = installLiveResourceRpc({
            read: (call) => call === 1 ? resourceResponse('a') : resourceResponse('b'),
            openMarker: (options) => {
                accountASubscriptionId ??= options.subscriptionId;
                return options.subscriptionId === accountASubscriptionId ? 'a' : 'b';
            },
            onNext: async (options) => {
                if (options.subscriptionId === accountASubscriptionId) {
                    return await new Promise<ReturnType<typeof invalidatedResponse>>((resolve) => {
                        resolveLateA = resolve;
                    });
                }
                return await new Promise((resolve) => {
                    options.signal.addEventListener('abort', () => {
                        resolve({ supported: false as const, reason: 'aborted' as const });
                    }, { once: true });
                });
            },
        });
        const accountA = await createAccountLifetime({ accountId: 'account-a' });
        let a: PluginUiResourceSnapshot | null = null;
        const b = { current: null as PluginUiResourceSnapshot | null };

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(
                <PluginContextualResourceStoreProvider>
                    <ResourceProbe binding={binding(accountA.lifetime)} onSnapshot={(snapshot) => { a = snapshot; }} />
                </PluginContextualResourceStoreProvider>,
            );
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => {
            expect(a?.digest).toBe(`sha256:${'a'.repeat(64)}`);
        });
        await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(1); });

        await act(async () => {
            accountA.retire();
            const accountB = await createAccountLifetime({ accountId: 'account-b' });
            tree?.update(<PluginContextualResourceStoreProvider>
                <ResourceProbe binding={binding(accountA.lifetime)} onSnapshot={(snapshot) => { a = snapshot; }} />
                <ResourceProbe binding={binding(accountB.lifetime)} onSnapshot={(snapshot) => { b.current = snapshot; }} />
            </PluginContextualResourceStoreProvider>);
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(a).toBeNull(); });
        await vi.waitFor(() => { expect(b.current?.digest).toBe(`sha256:${'b'.repeat(64)}`); });
        expect(machineResourceRpc.close).toHaveBeenCalledTimes(1);
        const readsBeforeLateA = machineResourceRpc.read.mock.calls.length;

        await act(async () => {
            resolveLateA!(invalidatedResponse(accountASubscriptionId!, 'c'));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(a).toBeNull();
        expect(b.current?.digest).toBe(`sha256:${'b'.repeat(64)}`);
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(readsBeforeLateA);

        await act(async () => { tree?.unmount(); });
    });

    it('replaces an observed generation family before an old consumer releases its read and watch', async () => {
        const rpc = installLiveResourceRpc({
            read: (call) => call === 1 ? resourceResponse('a') : resourceResponse('b'),
            openMarker: (options) => options.expectedCallerOccurrenceId === '7' ? 'a' : 'b',
        });
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const generationSeven = binding(account.lifetime, '7');
        const generationEight = binding(account.lifetime, '8');
        let oldSnapshot: PluginUiResourceSnapshot | null = null;
        let newSnapshot: PluginUiResourceSnapshot | null = null;

        function App(props: Readonly<{ showNew: boolean }>) {
            return (
                <PluginContextualResourceStoreProvider>
                    <ResourceProbe binding={generationSeven} onSnapshot={(snapshot) => { oldSnapshot = snapshot; }} />
                    {props.showNew ? <ResourceProbe binding={generationEight} onSnapshot={(snapshot) => { newSnapshot = snapshot; }} /> : null}
                </PluginContextualResourceStoreProvider>
            );
        }

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(<App showNew={false} />);
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(oldSnapshot?.digest).toBe(`sha256:${'a'.repeat(64)}`); });
        await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(1); });
        const oldWatchSignal = rpc.nextSignals[0]!;

        await act(async () => {
            tree?.update(<App showNew />);
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(newSnapshot?.digest).toBe(`sha256:${'b'.repeat(64)}`); });
        expect(oldWatchSignal.aborted).toBe(true);
        await vi.waitFor(() => { expect(machineResourceRpc.close).toHaveBeenCalledTimes(1); });
        expect(machineResourceRpc.read).toHaveBeenCalledTimes(2);
        expect(machineResourceRpc.open).toHaveBeenCalledTimes(2);

        await act(async () => { tree?.unmount(); });
    });

    it('returns no lease for a retired captured Account', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        account.retire();
        const ownerRef = { current: null as PluginContextualResourceStoreOwner | null };

        function OwnerProbe() {
            ownerRef.current = usePluginContextualResourceStoreOwner();
            return null;
        }

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(
                <PluginContextualResourceStoreProvider>
                    <OwnerProbe />
                </PluginContextualResourceStoreProvider>,
            );
        });

        expect(ownerRef.current).not.toBeNull();
        if (ownerRef.current === null) throw new Error('expected contextual Resource store owner');
        expect(ownerRef.current.acquire(binding(account.lifetime))).toBeNull();
        expect(machineResourceRpc.read).not.toHaveBeenCalled();
        expect(machineResourceRpc.open).not.toHaveBeenCalled();
        expect(machineResourceRpc.next).not.toHaveBeenCalled();
        expect(machineResourceRpc.close).not.toHaveBeenCalled();

        await act(async () => { tree?.unmount(); });
    });

    it('aborts the real mounted read/watch client when its caller aborts', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const controller = new AbortController();
        let observed: PluginUiResourceSnapshot | null = null;

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(
                <PluginContextualResourceStoreProvider>
                    <ResourceProbe
                        binding={binding(account.lifetime)}
                        signal={controller.signal}
                        onSnapshot={(snapshot) => { observed = snapshot; }}
                    />
                </PluginContextualResourceStoreProvider>,
            );
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(observed?.value).toBeDefined(); });
        await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(1); });

        await act(async () => {
            controller.abort();
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(observed).toBeNull(); });
        expect(rpc.nextSignals[0]?.aborted).toBe(true);
        await vi.waitFor(() => { expect(machineResourceRpc.close).toHaveBeenCalledTimes(1); });

        await act(async () => { tree?.unmount(); });
    });

    it('withholds a snapshot and releases the real lease when caller currentness turns false', async () => {
        const rpc = installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const exactBinding = binding(account.lifetime);
        let current = true;
        let observed: PluginUiResourceSnapshot | null = null;

        function App() {
            return (
                <PluginContextualResourceStoreProvider>
                    <ResourceProbe
                        binding={exactBinding}
                        isCurrent={() => current}
                        onSnapshot={(snapshot) => { observed = snapshot; }}
                    />
                </PluginContextualResourceStoreProvider>
            );
        }

        let tree: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            tree = renderer.create(<App />);
            await Promise.resolve();
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(observed?.value).toBeDefined(); });
        await vi.waitFor(() => { expect(rpc.nextSignals).toHaveLength(1); });

        current = false;
        await act(async () => {
            tree?.update(<App />);
            await Promise.resolve();
        });
        await vi.waitFor(() => { expect(observed).toBeNull(); });
        expect(rpc.nextSignals[0]?.aborted).toBe(true);
        await vi.waitFor(() => { expect(machineResourceRpc.close).toHaveBeenCalledTimes(1); });

        await act(async () => { tree?.unmount(); });
    });

    it('rebinds a retained native Resource hook when ordinary scope becomes declared and the declaration scope changes', async () => {
        let marker = 'a';
        installLiveResourceRpc({ read: () => resourceResponse(marker), openMarker: () => marker });
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const requestSurface = { pluginId: 'acme.composer', contributionId: 'widget', surfaceId: 'widget-native-scope',
            placement: 'appSurface' as const, platform: 'ios' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [] };
        let projection = normalizePluginInstalledUiDeclarations({}, 'ios', widgetInstalledPackage('acme.composer', 'Composer'));
        const controller = createBoundPluginSurfaceController({ facts: { ...requestSurface,
            accountLifetime: account.lifetime, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            sessionId: 'session-1', occurrenceId: 'occurrence-42',
            resourceContext: { kind: 'session', sessionId: 'session-1' },
            resourceCapability: { readable: true, dynamic: true }, pluginUiProjection: projection,
            readActionInputFacts: () => ({ pluginUiProjection: projection }),
            interactionEnabled: true, daemonInteractionEnabled: true } });
        const surface = createPluginSurfaceContextFixture();
        const hostApi = controller.hostApi;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: hostApi.handleRequest,
            installedMethods: hostApi.installedMethods });
        const lifetime = new AbortController();
        const retirement = controller.onRetire(() => lifetime.abort());
        const renderContext = { plugin: { id: 'acme.composer', version: '1.0.0' },
            surface, hostApi: adapter.api, signal: lifetime.signal };
        let snapshot: PluginUiResourceSnapshot | undefined;
        let refresh = async () => {};
        let mounts = 0;
        function NativeResourceBody() {
            const resource = useLivePluginResource(RESOURCE_ID);
            snapshot = resource.resource;
            refresh = resource.refresh;
            React.useEffect(() => { mounts += 1; }, []);
            return <Text>{snapshot.digest}</Text>;
        }
        const renderSurface = defineUiSurface(() => <NativeResourceBody />);
        const module = { renderSurface: (context: Parameters<typeof renderSurface>[0]) => {
            const result = renderSurface(context);
            if (result === null || React.isValidElement(result)) return result;
            throw new Error('Expected a React element from the native surface boundary');
        } };
        const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
        const render = (active = true) => <PluginReactNativeSurface surfaceId={requestSurface.surfaceId}
            decision={{ state: 'load', reason: 'compatible', diagnostics: [] }} module={module} interactionEnabled={active}
            privateHostBindings={{ resourceStore: controller.resourceStore, resourceStoreGeneration: 'occurrence-42',
                accountLifetime: { isCurrent: account.lifetime.isCurrent, onRetire: account.lifetime.onRetire } }}
            renderContext={{ ...renderContext, activity: { active } }} />;
        let tree!: renderer.ReactTestRenderer;
        try {
            await act(async () => { tree = renderer.create(render()); });
            await vi.waitFor(() => expect(snapshot?.digest).toBe(`sha256:${'a'.repeat(64)}`));
            expect(machineResourceRpc.read).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({ context: { kind: 'session', sessionId: 'session-1' } }));
            const body = tree.root.findByType(NativeResourceBody);
            const ordinary = controller.resourceStore!.getEntry(RESOURCE_ID);
            for (const [index, scope] of (['global', 'session'] as const).entries()) {
                const previous = controller.resourceStore!.getEntry(RESOURCE_ID);
                marker = ['b', 'c'][index]!;
                projection = widgetProjectionOf([], { 'acme.composer': widgetInstalledPackage('acme.composer', 'Composer') }, {
                    state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope },
                });
                await act(async () => { controller.updateMountedBindings?.({}); tree.update(render()); });
                await vi.waitFor(() => expect(snapshot?.digest).toBe(`sha256:${['b', 'c'][index]!.repeat(64)}`));
                expect(machineResourceRpc.read).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({
                    context: scope === 'global' ? { kind: 'global' } : { kind: 'session', sessionId: 'session-1' },
                }));
                expect(previous.getSnapshot()).toMatchObject({ error: { code: 'plugin_resource_not_found' } });
                expect((await previous.refresh()).value).toBeUndefined();
                expect(tree.root.findByType(NativeResourceBody)).toBe(body);
                expect(controller.hostApi).toBe(hostApi);
                expect(controller.isCurrent()).toBe(true);
                expect(renderContext.signal).toBe(lifetime.signal);
                expect(lifetime.signal.aborted).toBe(false);
                const currentView = controller.resourceStore;
                projection = { ...projection, resourcesById: { ...projection.resourcesById } };
                await act(async () => { controller.updateMountedBindings?.({}); tree.update(render()); });
                expect(controller.resourceStore).toBe(currentView);
                projection = { ...projection, resourcesById: { ...projection.resourcesById,
                    unrelated: { id: RESOURCE_ID, pluginId: 'acme.other', resourceKind: 'config', scope: 'global' } } };
                await act(async () => { controller.updateMountedBindings?.({}); tree.update(render()); });
                expect(controller.resourceStore).toBe(currentView);
            }
            expect(mounts).toBe(1);
            expect(ordinary.getSnapshot().value).toBeUndefined();
            marker = 'd';
            await act(async () => { await refresh(); });
            expect(snapshot?.digest).toBe(`sha256:${'d'.repeat(64)}`);
            const visibleReads = machineResourceRpc.read.mock.calls.length;
            await act(async () => { tree.update(render(false)); });
            marker = 'e';
            await act(async () => { await refresh(); });
            expect.soft(machineResourceRpc.read).toHaveBeenCalledTimes(visibleReads);
            expect.soft(snapshot?.digest).toBe(`sha256:${'d'.repeat(64)}`);
            expect(tree.root.findByType(NativeResourceBody)).toBe(body);

            await act(async () => { tree.update(render()); });
            await vi.waitFor(() => expect(snapshot?.digest).toBe(`sha256:${'e'.repeat(64)}`));

            const removed = controller.resourceStore!.getEntry(RESOURCE_ID);
            projection = { ...projection, resourcesById: {} };
            await act(async () => { controller.updateMountedBindings?.({}); tree.update(render()); });
            expect(snapshot).toMatchObject({ error: { code: 'plugin_resource_not_found' } });
            expect(snapshot?.value).toBeUndefined();
            const reads = machineResourceRpc.read.mock.calls.length;
            await act(async () => { await refresh(); });
            expect(snapshot?.value).toBeUndefined();
            expect(machineResourceRpc.read.mock.calls).toHaveLength(reads);
            expect((await removed.refresh()).value).toBeUndefined();
            expect(tree.root.findByType(NativeResourceBody)).toBe(body);
            expect(mounts).toBe(1);
            expect(controller.hostApi).toBe(hostApi);
            expect(controller.isCurrent()).toBe(true);
            expect(lifetime.signal.aborted).toBe(false);
        } finally {
            await act(async () => { tree?.unmount(); });
            retirement.dispose(); adapter.dispose(); controller.dispose();
        }
    });

    it('withdraws a declaration at committed reconciliation, never while a sibling Resource consumer renders', async () => {
        installLiveResourceRpc();
        const account = await createAccountLifetime({ accountId: 'account-a' });
        const requestSurface = { pluginId: 'acme.composer', contributionId: 'widget', surfaceId: 'widget-native-render',
            placement: 'appSurface' as const, platform: 'ios' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [] };
        let projection = widgetProjectionOf([], { 'acme.composer': widgetInstalledPackage('acme.composer', 'Composer') }, {
            state: { id: RESOURCE_ID, pluginId: 'acme.composer', resourceKind: 'config', contentType: 'application/json', scope: 'global' },
        });
        const controller = createBoundPluginSurfaceController({ facts: { ...requestSurface,
            accountLifetime: account.lifetime, machineId: 'machine-1', serverId: account.lifetime.scope.serverId,
            sessionId: 'session-1', occurrenceId: 'occurrence-42',
            resourceContext: { kind: 'session', sessionId: 'session-1' },
            resourceCapability: { readable: true, dynamic: true }, pluginUiProjection: projection,
            readActionInputFacts: () => ({ pluginUiProjection: projection }),
            interactionEnabled: true, daemonInteractionEnabled: true } });
        const surface = createPluginSurfaceContextFixture();
        const hostApi = controller.hostApi;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: hostApi.handleRequest, installedMethods: hostApi.installedMethods });
        const lifetime = new AbortController();
        const renderContext = { plugin: { id: 'acme.composer', version: '1.0.0' },
            surface, hostApi: adapter.api, signal: lifetime.signal };
        // Two real consumers of one declared Resource: while one renders, the other is subscribed.
        const snapshots: Partial<Record<'first' | 'second', PluginUiResourceSnapshot>> = {};
        function ResourceBody(props: Readonly<{ slot: 'first' | 'second' }>) {
            const resource = useLivePluginResource(RESOURCE_ID);
            snapshots[props.slot] = resource.resource;
            return <Text>{resource.resource.digest}</Text>;
        }
        const renderSurface = defineUiSurface(() => <><ResourceBody slot="first" /><ResourceBody slot="second" /></>);
        const module = { renderSurface: (context: Parameters<typeof renderSurface>[0]) => {
            const result = renderSurface(context);
            if (result === null || React.isValidElement(result)) return result;
            throw new Error('Expected a React element from the native surface boundary');
        } };
        const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
        const render = () => <PluginReactNativeSurface surfaceId={requestSurface.surfaceId}
            decision={{ state: 'load', reason: 'compatible', diagnostics: [] }} module={module} interactionEnabled
            privateHostBindings={{ resourceStore: controller.resourceStore, resourceStoreGeneration: 'occurrence-42',
                accountLifetime: { isCurrent: account.lifetime.isCurrent, onRetire: account.lifetime.onRetire } }}
            renderContext={renderContext} />;
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        let tree!: renderer.ReactTestRenderer;
        try {
            await act(async () => { tree = renderer.create(render()); });
            await vi.waitFor(() => expect(snapshots.first?.digest).toBeDefined());
            await vi.waitFor(() => expect(snapshots.second?.digest).toBeDefined());
            projection = { ...projection, resourcesById: {} };
            await act(async () => { tree.update(render()); });
            expect(consoleError.mock.calls.filter(([message]) => String(message).includes('Cannot update a component'))).toEqual([]);
            // The committed binding update is the point that withdraws demand and notifies both consumers.
            await act(async () => { controller.updateMountedBindings?.({}); });
            expect(snapshots.first).toMatchObject({ error: { code: 'plugin_resource_not_found' } });
            expect(snapshots.second).toMatchObject({ error: { code: 'plugin_resource_not_found' } });
            expect(consoleError.mock.calls.filter(([message]) => String(message).includes('Cannot update a component'))).toEqual([]);
        } finally {
            consoleError.mockRestore();
            await act(async () => { tree?.unmount(); });
            adapter.dispose(); controller.dispose();
        }
    });
});
