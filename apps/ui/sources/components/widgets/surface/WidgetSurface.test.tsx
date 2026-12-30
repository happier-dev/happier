import * as React from 'react';
import { act } from 'react-test-renderer';
import { t } from '@/text';
import * as Unistyles from 'react-native-unistyles';
import { expect, it, vi } from 'vitest';
import { getWidgetSizeFootprintV1, proposeWidgetInputDefaultBindingsV1, WidgetDefinitionV1Schema, type WidgetInputBindingsV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import * as strictJsonValue from '@happier-dev/protocol/json/strictJsonValue';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { createDeferred, renderScreen, renderHook, flushHookEffects } from '@/dev/testkit';
import { useConfiguredAppBuiltinWidgetTarget, useConfiguredWidgetTarget } from '@/sync/domains/widgets/useConfiguredWidgetTarget';
import type { ConfiguredWidgetTargetResolution } from '@/sync/domains/widgets/widgetBinding';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary, createLayoutArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createUsageQueryBatchFetchBoundary } from '@/dev/testkit/harness/usageQueryBatchHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { SessionSystemRecordStoredPageResponseSchema, SessionSystemRecordStoredReadResponseSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decryptSocketNewArtifactUpdate, type ArtifactDataKeyCache } from '@/sync/engine/artifacts/syncArtifacts';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { ProjectBuiltinWidgetBody } from '@/components/projects/widgets/ProjectBuiltinWidgetBody';
import { WidgetSurface } from './WidgetSurface';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { describeAuthoredWidgetDefinitionV1, readWidgetDescriptor, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { Text } from '@/components/ui/text/Text';
import { HostedHtmlSurfaceAdapter } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { useSessionCallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/useSessionCallerHostedHtmlRuntime';
import { SessionWidgetHost } from '@/components/sessions/board/SessionWidgetHost';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionSystemRecordStoredSchema} from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { HappierDataMetric, StackedSeriesChart, type HappierSeries } from '@happier-dev/plugin-ui/presentation';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { readUsageWidgetPageContext, readUsageWidgetPageScope } from '@/components/settings/usage/usageWidgetPageContext';
import { ConfiguredWidgetRefusal, WidgetAboutContext } from '@/components/widgets/InstalledWidgetSurface';
import { SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';
import { createSessionBoardSourceAvailabilityResolver } from '@/components/sessions/board/sessionBoardItemPresentation';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { loadPluginUiHostSupport } from '@/components/plugins/hostApi/loadPluginUiHostSupport';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { widgetProjectionOf, widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { darkTheme, lightTheme } from '@/theme';
import { createWorkBoardV1, WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { recordMachineRequestFailed, recordMachineRequestSucceeded } from '@/sync/domains/machines/reachability/machineReachability';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { createWorkBoardAccountStore } from '@/components/boards/model/workBoardAccountStore';
import { useBoardWidgets } from '@/components/boards/model/useBoardContent';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { useWidgetFrameTitle } from '@/components/widgets/frame/widgetFrameTitle';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { parseToken } from '@/utils/auth/parseToken';
import { buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, WidgetAreaLayoutV1Schema, WidgetLayoutFragmentSummaryV1Schema } from '@happier-dev/protocol/widgets';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, PublicProfileSnapshotV1Schema } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileOwnerReadV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { BoardWidgetCard } from '@/components/boards/cards/BoardWidgetCard';
import { WidgetArea } from '@/components/widgets/area/WidgetArea';
import { useProjectWidgetAreaBinding } from '@/components/widgets/area/useProjectWidgetAreaBinding';
import { WidgetGroupFragmentPreview } from '@/components/widgets/group/widgetGroupFragmentSetup';
import { WidgetSetupPreview } from './WidgetSetupPreview';

// Statically imported surface consumers reach Sync; install its external Socket boundary before that graph loads.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The physical browser frame is the platform boundary; the bundle, renderer,
// viewer runtime, capability admission and bridge remain real.
const frames = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@/components/browser/frame/BrowserViewFrame.web', () => ({
    BrowserViewFrame: (props: Readonly<{ engine?: Record<string, unknown> }>) => {
        if (props.engine) frames.push(props.engine);
        return React.createElement('BrowserViewFrame', { testID: 'html-copy-frame', engine: props.engine });
    },
}));

installDisconnectedServerSocketBoundary();

it('offers Studio Mac input repair when its offline Machine is revoked', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://studio-binding.test',
        accountId: 'viewer', request: http.request });
    const account = getActiveServerAccountScope()!;
    const scope: WidgetSurfaceRefV1 = { ...account, owner: { kind: 'home' } };
    const definition = { kind: 'builtin', id: 'machine_vitals' } as const;
    const descriptor = readWidgetDescriptor(null, definition)!;
    const machine = createMachineFixture({ id: 'studio-original', active: false, activeAt: Date.now() });
    const replacement = createMachineFixture({ id: 'studio-replacement', active: true, activeAt: Date.now() });
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime() };
    const instance: WidgetInstanceV1 = { v: 1, id: 'studio-binding', definition, bindings: {
        machine: { kind: 'value', value: { serverId: account.serverId, machineId: machine.id } },
    } };
    await publishMachineInventoryForTest(account, [machine, replacement]);
    const hook = await renderHook(() => useConfiguredAppBuiltinWidgetTarget({ scope, instance, descriptor,
        providedContext: {}, appRuntime: runtime }));
    try {
        expect(hook.getCurrent()).toMatchObject({ status: 'ready', input: { machine: { machineId: machine.id } } });
        await act(async () => {
            await publishMachineInventoryForTest(account, [{ ...machine, revokedAt: Date.now() }, replacement]);
        });
        expect(hook.getCurrent()).toMatchObject({ status: 'invalid', reasonCode: 'widget_input_option_unavailable',
            repair: { kind: 'input', field: { path: 'machine' } } });
    } finally { await hook.unmount(); await connection.dispose(); }
});

it('keeps seven widget target readers quiet for Profile clocks while a personal connection withdrawal still reaches each reader', async () => {
    const surface = { pluginId: 'com.acme.metrics', localId: 'widget' };
    const value = { service: { pluginId: surface.pluginId, localId: 'cloud' }, accountId: 'mine' };
    const profile = AccountProfileSchema.parse({ id: 'viewer', connectedAccountsV4: [{ ref: value, status: 'connected', authenticationModeId: 'token',
        configurationReady: true, configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [] }] });
    const http = createHomeHubArtifactHttpBoundary('viewer', profile);
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-profile-facts.test', accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope()!;
    storage.getState().applyProfile(profile);
    const definition = { kind: 'installed', surface } as const;
    const projection = widgetProjectionOf([{ ...surface, target: 'app', homeDefault: 'shown' }], {
        [surface.pluginId]: widgetInstalledPackage(surface.pluginId, 'Metrics'),
    });
    const descriptor: WidgetCandidate = { ...readWidgetDescriptor(projection, definition)!,
        inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'select', connectedAccountOptions: true }] },
        inputSchema: { type: 'object', properties: { connection: { type: 'object', properties: { service: { type: 'object',
            properties: { pluginId: { type: 'string' }, localId: { type: 'string' } }, required: ['pluginId', 'localId'], additionalProperties: false },
            accountId: { type: 'string' } }, required: ['service', 'accountId'], additionalProperties: false } }, additionalProperties: false } };
    const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const, interactionEnabled: true,
        machineId: null, serverId: viewer.serverId, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const observations: ConfiguredWidgetTargetResolution[][] = Array.from({ length: 7 }, () => []);
    const instances: WidgetInstanceV1[] = observations.map((_, index) => ({ v: 1, id: `pin-${index}`, definition,
        bindings: { connection: { kind: 'value', value } } }));
    function Probe({ index }: { index: number }) {
        const result = useConfiguredWidgetTarget({ scope: { ...viewer, owner: { kind: 'home' } }, instance: instances[index]!, descriptor,
            providedContext: {}, appRuntime: runtime });
        observations[index]!.push(result);
        return null;
    }
    const screen = await renderScreen(<>{observations.map((_, index) => <Probe key={index} index={index} />)}</>);
    try {
        await vi.waitFor(() => expect(observations.map(rows => rows.at(-1))).toEqual(Array(7).fill(expect.objectContaining({ status: 'ready' }))));
        await flushHookEffects();
        const initial = observations.map(rows => rows.length);
        for (let timestamp = 1; timestamp <= 3; timestamp++) {
            await act(async () => { storage.getState().applyProfile({ ...profile, timestamp }); });
        }
        expect(observations.map((rows, index) => rows.length - initial[index]!)).toEqual(Array(7).fill(0));
        expect(storage.getState().profile.timestamp).toBe(3);
        await act(async () => { storage.getState().applyProfile({ ...profile, timestamp: 4, connectedAccountsV4: [] }); });
        expect(observations.map(rows => rows.at(-1)?.status)).toEqual(Array(7).fill('denied'));
        await act(async () => { storage.getState().applyProfile({ ...profile, timestamp: 5 }); });
        expect(observations.map(rows => rows.at(-1)?.status)).toEqual(Array(7).fill('ready'));
    } finally { await screen.unmount(); await connection.dispose(); }
});

it('settles the frame title from the installed body read without a second definition request', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const request = vi.spyOn(http, 'request');
    const definitionReads = () => request.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/v1/artifacts/')).length;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-title-settlement.test', accountId: 'viewer', request: http.request });
    const scope = { ...getActiveServerAccountScope()!, owner: { kind: 'home' as const } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'unavailable-title', definition: {
        kind: 'installed', surface: { pluginId: 'missing-plugin', localId: 'home' },
    }, bindings: {} };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'establishing' as const,
        interactionEnabled: false, machineId: null, serverId: scope.serverId, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' as const },
        reloadClientExecutables() {}, reloadConnectedAccountProjection() {} };
    let title: ReturnType<typeof useWidgetFrameTitle>['title'] = '';
    function Frame(props: { runtime: React.ComponentProps<typeof AppShellPluginUiProjectionValueProvider>['value'] }) {
        const frame = useWidgetFrameTitle(instance, null);
        title = frame.title;
        return <WidgetSurface scope={scope} instance={instance} descriptor={null} providedContext={{}}
            appRuntime={props.runtime} recordRevision="title:1" presentation="content" testID="title-body"
            onDefinitionRead={frame.onDefinitionRead} />;
    }
    const render = (value: React.ComponentProps<typeof AppShellPluginUiProjectionValueProvider>['value']) =>
        <AppShellPluginUiProjectionValueProvider value={value}><Frame runtime={value} /></AppShellPluginUiProjectionValueProvider>;
    const screen = await renderScreen(render(runtime));
    try {
        expect(typeof title).not.toBe('string');
        expect(definitionReads()).toBe(0);
        await screen.update(render({ ...runtime, phase: 'unavailable', unavailableReasonCode: 'plugin_runtime_unavailable' }));
        expect(screen.tree.root.findAllByType(SurfaceStateCard).map(card => card.props.kind)).toContain('unavailable');
        expect(title).toBe(t('sessionBoard.item.pluginUnavailable.title'));
        expect(definitionReads()).toBe(0);
    } finally { await screen.unmount(); await connection.dispose(); }
});

it('calls a saved view\u2019s widget by the view\u2019s own name until the person names the copy', async () => {
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://view-widget-title.test', accountId: 'viewer', request: createHomeHubArtifactHttpBoundary('viewer').request });
    const surface = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID };
    const projection = widgetProjectionOf([{ ...surface, target: 'app', homeDefault: 'shown' }], { [surface.pluginId]: widgetInstalledPackage(surface.pluginId, 'Data Views') });
    const runtime = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const, interactionEnabled: true,
        machineId: null, serverId: getActiveServerAccountScope()!.serverId, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
        clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {} };
    await act(async () => { storage.getState().addArtifact({ id: 'orders-view', header: { title: 'Orders per hour' }, title: 'Orders per hour', headerVersion: 1, seq: 1,
        createdAt: 1, updatedAt: 1, isDecrypted: true } as Parameters<ReturnType<typeof storage.getState>['addArtifact']>[0]); });
    const instance: WidgetInstanceV1 = { v: 1, id: 'orders-card', definition: { kind: 'installed', surface },
        bindings: { artifactId: { kind: 'value', value: 'orders-view' } } };
    const wrapper = ({ children }: React.PropsWithChildren) => <AppShellPluginUiProjectionValueProvider value={runtime}>{children}</AppShellPluginUiProjectionValueProvider>;
    const hook = await renderHook((props: { instance: WidgetInstanceV1 }) => useWidgetFrameTitle(props.instance, { title: 'Data View' }), { initialProps: { instance }, wrapper });
    try {
        expect(hook.getCurrent()).toMatchObject({ title: 'Orders per hour', name: 'Orders per hour' });
        await hook.rerender({ instance: { ...instance, displayName: 'My orders' } });
        expect(hook.getCurrent()).toMatchObject({ title: 'My orders', name: 'My orders' });
        // A view this reader can\u2019t open keeps the widget\u2019s own name.
        await act(async () => { storage.getState().addArtifact({ id: 'closed-view', header: null, title: null, headerVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1, isDecrypted: true } as Parameters<ReturnType<typeof storage.getState>['addArtifact']>[0]); });
        await hook.rerender({ instance: { ...instance, bindings: { artifactId: { kind: 'value', value: 'closed-view' } } } });
        expect(hook.getCurrent()).toMatchObject({ title: 'Data View', name: 'Data View' });
    } finally { await hook.unmount(); await connection.dispose(); }
});

it('says Not set up for a requested widget whose plugin is absent from the current installation inventory', async () => {
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-installation.test', accountId: 'viewer', request: createHomeHubArtifactHttpBoundary('viewer').request });
    const scope = { ...getActiveServerAccountScope()!, owner: { kind: 'sessionBoard' as const, sessionId: 'session-a' } };
    const runtime = { pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1 }, pluginBrowserProjection: null,
        phase: 'current' as const, interactionEnabled: true, machineId: 'machine-a', serverId: scope.serverId,
        platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
        clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {} };
    const instance: WidgetInstanceV1 = { v: 1, id: 'session-task-list', definition: {
        kind: 'installed', surface: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'session-tasks' },
    }, bindings: {} };
    try {
        const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={runtime}>
            <WidgetSurface scope={scope} instance={instance} descriptor={null} providedContext={{}} appRuntime={runtime}
                recordRevision="missing:1" presentation="content" testID="missing-widget" />
        </AppShellPluginUiProjectionValueProvider>);
        expect(screen.tree.root.findAllByType(SurfaceStateCard).map(card => card.props.title)).toContain('Not set up');
        const installed = { ...runtime, pluginUiProjection: { ...runtime.pluginUiProjection,
            installedPackagesById: { [TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]: widgetInstalledPackage(TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, "Triage") } } };
        await screen.update(<AppShellPluginUiProjectionValueProvider value={installed}>
            <WidgetSurface scope={scope} instance={instance} descriptor={null} providedContext={{}} appRuntime={installed}
                recordRevision="missing:1" presentation="content" testID="missing-widget" />
        </AppShellPluginUiProjectionValueProvider>);
        expect(screen.tree.root.findAllByType(SurfaceStateCard).map(card => card.props.title)).not.toContain('Not set up');
    } finally { await connection.dispose(); }
});

it('explains another Account\u2019s saved definition as a neutral durable fact with its host\u2019s About, never as a start-up state', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://private-definition.test', accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope()!;
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const, interactionEnabled: true,
        machineId: 'machine-1', serverId: viewer.serverId, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
        clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
    const about = vi.fn();
    const screen = await renderScreen(<WidgetAboutContext.Provider value={about}><WidgetSurface scope={{ serverId: viewer.serverId, accountId: 'dashboard-owner', owner: { kind: 'workBoard', boardId: 'shared-board' } }}
        instance={{ v: 1, id: 'private-copy', definition: { kind: 'artifact', artifactId: 'owner-private-definition' }, bindings: {} }} descriptor={null}
        admittedViewer={viewer} providedContext={{}} appRuntime={runtime} recordRevision="private:1" presentation="content" testID="private-definition" /></WidgetAboutContext.Provider>);
    try {
        const cards = screen.tree.root.findAllByType(SurfaceStateCard);
        expect(cards).toHaveLength(1);
        expect(cards[0]!.props).toMatchObject({ kind: 'unavailable', replacesContent: true, diagnosticCode: 'widget_definition_not_found' });
        await screen.pressByTestIdAsync('private-definition-about');
        expect(about).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); await connection.dispose(); }
});

it('mounts the exact installed app widget from a multi-machine Home union and retires on viewer loss', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://installed-widget-union.test', accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope()!;
    const definition = { kind: 'installed', surface: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'latest' } } as const;
    const union = unionPluginUiProjections([
        { machineId: 'origin-a', serverId: viewer.serverId, phase: 'current', interactionEnabled: true,
            projection: widgetProjectionOf([{ ...definition.surface, target: 'app', homeDefault: 'shown' }], {
                [definition.surface.pluginId]: widgetInstalledPackage(definition.surface.pluginId, 'PRs & Issues'),
            }) },
        { machineId: 'origin-b', serverId: viewer.serverId, phase: 'current', interactionEnabled: true, projection: EMPTY_PLUGIN_UI_PROJECTION },
    ]);
    const runtime = { ...union, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const descriptor = readWidgetDescriptor(union.pluginUiProjection, definition);
    expect(descriptor).not.toBeNull();
    const screen = await renderScreen(<WidgetSurface scope={{ ...viewer, owner: { kind: 'home' } }}
        instance={{ v: 1, id: 'latest-copy', definition, bindings: {} }} descriptor={descriptor}
        providedContext={{}} appRuntime={runtime} recordRevision="latest:1" presentation="content"
        reference={<Text testID="latest-admitted-reference">Open PRs &amp; Issues</Text>} testID="latest-union" />);
    let disconnected = false;
    try {
        expect(screen.tree.root.findAllByType(ConfiguredWidgetRefusal)).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'latest-admitted-reference' }).length).toBeGreaterThan(0);
        await React.act(async () => { await connection.dispose(); disconnected = true; });
        expect(screen.tree.root.findAllByProps({ testID: 'latest-admitted-reference' })).toHaveLength(0);
        expect(http.writes).toEqual([]);
    } finally { await screen.unmount(); if (!disconnected) await connection.dispose(); }
});

it.each([
    { accountId: 'owner', mayRead: true },
    { accountId: 'viewer', mayRead: true },
    { accountId: 'board-only-viewer', mayRead: false },
])('names the saved Board widget only with definition access for $accountId', async ({ accountId, mayRead }) => {
    const saved = WidgetDefinitionV1Schema.parse({ v: 1, id: 'shared-definition', name: 'Board marks',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Granted by the owner' } } } });
    const owner = 'owner';
    const definition = createLayoutArtifactHttpBoundary(owner, { artifactId: saved.id, kind: 'widget-definition.v1',
        defaultLayout: saved, parseLayout: WidgetDefinitionV1Schema.parse, buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    definition.seed(saved);
    const home = createHomeHubArtifactHttpBoundary(accountId, undefined, { sessionList: () => [] });
    const callers = new Set<string>();
    const connection = await restoreServerAccountForTest({ serverUrl: `https://shared-definition-${accountId}.test`, accountId, request: (url, init) => {
        const path = new URL(String(url)).pathname;
        const batch = path === '/v1/artifacts/read'
            ? ArtifactReadBatchHttpInputV1Schema.parse(JSON.parse(String(init?.body))) : null;
        if (path !== `/v1/artifacts/${saved.id}` && !batch?.artifactIds.includes(saved.id)) return home.request(url, init);

        const headers = init?.headers;
        const authorization = headers && 'get' in headers && typeof headers.get === 'function'
            ? headers.get('authorization') : new Headers(headers).get('authorization');
        const caller = authorization?.startsWith('Bearer ') ? parseToken(authorization.slice(7)) : 'unsigned';
        callers.add(caller);
        // The Home conceals a saved Artifact without a grant on both exact transports.
        if (caller !== owner && caller !== 'viewer') {
            if (batch) return Promise.resolve(createArtifactReadBatchHttpResponse(batch,
                artifactId => ({ artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false })));
            return Promise.resolve(Response.json({ error: 'Artifact not found' }, { status: 404 }));
        }
        definition.setCallerAccess(caller === owner ? 'owner' : 'view');
        return definition.request(url, init);
    } });
    const viewer = getActiveServerAccountScope()!;
    const scope = { serverId: viewer.serverId, accountId: owner, owner: { kind: 'workBoard' as const, boardId: 'shared-board' } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'board-marks', definition: { kind: 'artifact', artifactId: saved.id }, bindings: {} };
    const ref = { surface: scope, instanceId: instance.id };
    const dispatch = async () => { throw new Error('Viewing the card must not write the Board'); };
    const renderCard = (placed: WidgetInstanceV1) => (
        <InjectedAuthProvider credentials={connection.credentials}>
            <BoardWidgetCard boardId="shared-board" placement={{ kind: 'widget', ref, instance: placed, size: 'medium' }}
                scope={scope} admittedViewer={accountId === owner ? undefined : viewer} descriptor={null} size="medium"
                index={0} count={1} active readOnly dispatch={dispatch} testID="board-marks" />
        </InjectedAuthProvider>
    );
    const screen = await renderScreen(renderCard(instance));
    try {
        if (mayRead) {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Granted by the owner'));
            expect(screen.getTextContent()).toContain(saved.name);
            await screen.update(renderCard({ ...instance, displayName: 'Renamed by the owner' }));
            expect(screen.getTextContent()).toContain('Renamed by the owner');
            expect(screen.getTextContent()).toContain('Granted by the owner');
        } else {
            await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).map(card => card.props.diagnosticCode))
                .toContain('widget_definition_not_found'));
            expect(screen.getTextContent()).not.toContain(saved.name);
        }
        expect(callers).toEqual(new Set([accountId]));
    } finally { await screen.unmount(); await connection.dispose(); }
});

it('renders an exact saved definition while unrelated layout reads remain pending', async () => {
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'literal-table', name: 'Orders',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Exact saved data' } } } });
    const http = createLayoutArtifactHttpBoundary('viewer', { artifactId: definition.id, kind: 'widget-definition.v1',
        defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    http.seed(definition);
    let finishLayout!: (response: Response) => void;
    const pendingLayout = new Promise<Response>(resolve => { finishLayout = resolve; });
    let deleted = false;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-exact-read.test', accountId: 'viewer', request: (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/') && !path.startsWith(`/v1/artifacts/${definition.id}`)) return pendingLayout;
        if (deleted && path === `/v1/artifacts/${definition.id}`) return Promise.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
        return http.request(url, init);
    } });
    const viewer = getActiveServerAccountScope()!;
    const reference = { kind: 'artifact' as const, artifactId: definition.id };
    const runtime = { phase: 'establishing' as const, interactionEnabled: false, machineId: null, serverId: null,
        pluginUiProjection: null, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const body = (addressed?: React.ComponentProps<typeof WidgetSurface>['addressed']) => <WidgetSurface scope={{ ...viewer, owner: { kind: 'home' } }}
        instance={{ v: 1, id: 'literal-instance', definition: reference, bindings: {} }}
        descriptor={describeAuthoredWidgetDefinitionV1(definition, reference, null)} providedContext={{}}
        addressed={addressed} accountLifetime={runtime.accountLifetime ?? undefined}
        recordRevision="literal" appRuntime={runtime} presentation="content" testID="exact-saved" />;
    const frame = <WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')!,
        geometry: { width: 320, height: 200 } }}>{body()}</WidgetPresentationProvider>;
    let activeArtifactSubscriptions = 0;
    const subscribeToStorage = storage.subscribe;
    const subscribe = vi.spyOn(storage, 'subscribe').mockImplementation((listener, filter) => {
        const unsubscribe = subscribeToStorage(listener, filter);
        const artifacts = filter?.artifacts;
        if (!artifacts || artifacts === true || !artifacts.includes(definition.id)) return unsubscribe;
        activeArtifactSubscriptions++;
        return () => {
            activeArtifactSubscriptions--;
            unsubscribe();
        };
    });
    const screen = await renderScreen(frame);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Exact saved data'));
        const addressed = storage.getState().artifacts[definition.id];
        expect(addressed).toMatchObject({ id: definition.id, ownerAccountId: viewer.accountId, body: expect.any(String) });
        const framedSubscriptions = activeArtifactSubscriptions;

        await screen.update(body({ artifact: addressed! }));
        expect(screen.getTextContent()).toContain('Exact saved data');
        const addressedSubscriptions = activeArtifactSubscriptions;

        await screen.update(frame);
        deleted = true;
        await React.act(async () => { storage.getState().deleteArtifact(definition.id); });
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Exact saved data'));
        expect({ framedSubscriptions, addressedSubscriptions }).toEqual({ framedSubscriptions: 1, addressedSubscriptions: 0 });
    } finally {
        subscribe.mockRestore();
        finishLayout(Response.json({ error: 'not_found' }, { status: 404 }));
        await screen.unmount();
        await connection.dispose();
    }
});

it('gives an unframed saved chart the room its size declares, never its own measured box, so it cannot grow every frame', async () => {
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'saved-chart', name: 'Checks',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'chart', label: 'Checks', style: 'bar', rows: [],
            data: { kind: 'value', value: [{ x: 'Mon', y: 2 }, { x: 'Tue', y: 4 }] },
            x: { path: ['x'], type: 'string' }, y: { path: ['y'], type: 'number' } } } } });
    const http = createLayoutArtifactHttpBoundary('viewer', { artifactId: definition.id, kind: 'widget-definition.v1',
        defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    http.seed(definition);
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://saved-chart-room.test', accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope()!;
    const reference = { kind: 'artifact' as const, artifactId: definition.id };
    const runtime = { phase: 'establishing' as const, interactionEnabled: false, machineId: null, serverId: null,
        pluginUiProjection: null, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    // The Artifact page's mount: no frame, no size of its own.
    const screen = await renderScreen(<WidgetSurface scope={{ ...viewer, owner: { kind: 'home' } }}
        instance={{ v: 1, id: 'artifact-view:saved-chart', definition: reference, bindings: {} }}
        descriptor={describeAuthoredWidgetDefinitionV1(definition, reference, null)} providedContext={{}}
        recordRevision="saved-chart:1" appRuntime={runtime} presentation="content" testID="artifact" />);
    const plotHeight = () => Math.max(...screen.findByTestId('plugin-declarative-chart')!.findAll(node =>
        typeof node.type === 'string' && typeof node.props.style?.height === 'number').map(node => node.props.style.height as number));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('plugin-declarative-chart')).not.toBeNull());
        const box = screen.findByTestId('artifact.geometry')!;
        await React.act(async () => { box.props.onLayout({ nativeEvent: { layout: { width: 900, height: 300 } } }); });
        const settled = plotHeight();
        // The chart drew taller than its room (its labels and Details row), so the box grew: the room must not follow.
        await React.act(async () => { box.props.onLayout({ nativeEvent: { layout: { width: 900, height: 300 + 88 } } }); });
        await React.act(async () => { box.props.onLayout({ nativeEvent: { layout: { width: 900, height: 300 + 2 * 88 } } }); });
        expect(plotHeight()).toBe(settled);
    } finally {
        await screen.unmount();
        await connection.dispose();
    }
});

it('renews a pending exact saved definition read when the same Account lifetime is restored', async () => {
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'renewed-definition', name: 'Renewed',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Renewed saved data' } } } });
    const http = createLayoutArtifactHttpBoundary('viewer', { artifactId: definition.id, kind: 'widget-definition.v1',
        defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    http.seed(definition);
    const inventory = createDeferred<Response>();
    const firstRead = createDeferred<Response>();
    let firstReadSignal: AbortSignal | null | undefined;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-lifetime-read.test', accountId: 'viewer', request: (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/') && path !== `/v1/artifacts/${definition.id}`) return inventory.promise;
        if (path === `/v1/artifacts/${definition.id}` && firstReadSignal === undefined) {
            firstReadSignal = init?.signal;
            firstReadSignal?.addEventListener('abort', () => firstRead.reject(firstReadSignal?.reason), { once: true });
            return firstRead.promise;
        }
        return http.request(url, init);
    } });
    const viewer = getActiveServerAccountScope()!;
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const reference = { kind: 'artifact' as const, artifactId: definition.id };
    const runtime = { phase: 'establishing' as const, interactionEnabled: false, machineId: null, serverId: null,
        pluginUiProjection: null, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: lifetime };
    const surface = <WidgetSurface scope={{ ...viewer, owner: { kind: 'home' } }}
        instance={{ v: 1, id: 'renewed-instance', definition: reference, bindings: {} }}
        descriptor={describeAuthoredWidgetDefinitionV1(definition, reference, null)} providedContext={{}}
        recordRevision="renewed" appRuntime={runtime} presentation="content" testID="renewed-saved" />;
    const screen = await renderScreen(surface);
    try {
        await vi.waitFor(() => expect(firstReadSignal).toBeInstanceOf(AbortSignal));
        await React.act(async () => {
            // The canonical owner renews even a restored connection to the same Home and Account.
            retireActiveServerAccountScopeLifetime();
            const restored = captureActiveServerAccountScopeLifetime()!;
            expect(restored).not.toBe(lifetime);
            expect(restored.scope).toEqual(viewer);
            await screen.update(React.cloneElement(surface, { appRuntime: { ...runtime, accountLifetime: restored } }));
        });
        expect(firstReadSignal?.aborted).toBe(true);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Renewed saved data'));
    } finally {
        inventory.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
        firstRead.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
        await screen.unmount();
        await connection.dispose();
    }
});

it('opens a socket-only saved definition through exact HTTP authority before rendering it', async () => {
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'socket-definition', name: 'Socket definition',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Authenticated saved data' } } } });
    const http = createLayoutArtifactHttpBoundary('viewer', { artifactId: definition.id, kind: 'widget-definition.v1',
        defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    http.seed(definition);
    const inventory = createDeferred<Response>();
    const exactRead = createDeferred<void>();
    let exactReadEntered = false;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-socket-authority.test', accountId: 'viewer', request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/') && path !== `/v1/artifacts/${definition.id}`) return inventory.promise;
        if (path === `/v1/artifacts/${definition.id}`) {
            exactReadEntered = true;
            await exactRead.promise;
        }
        return http.request(url, init);
    } });
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    // Content-only Socket.IO messages carry bytes and revisions, never HTTP owner/grant facts.
    const socketRow = await decryptSocketNewArtifactUpdate({ artifactId: definition.id,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildWidgetDefinitionArtifactHeaderV1(definition)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(definition) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, encryption: null, artifactDataKeys });
    expect(socketRow).toMatchObject({ isDecrypted: true, body: JSON.stringify(definition) });
    expect(socketRow?.ownerAccountId).toBeUndefined();
    expect(socketRow?.access).toBeUndefined();
    if (!socketRow) throw new Error('Expected a readable socket Artifact');
    await React.act(async () => { storage.getState().addArtifact(socketRow); });
    const viewer = getActiveServerAccountScope()!;
    const reference = { kind: 'artifact' as const, artifactId: definition.id };
    const runtime = { phase: 'establishing' as const, interactionEnabled: false, machineId: null, serverId: null,
        pluginUiProjection: null, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const screen = await renderScreen(<WidgetSurface scope={{ ...viewer, owner: { kind: 'home' } }}
        instance={{ v: 1, id: 'socket-instance', definition: reference, bindings: {} }}
        descriptor={describeAuthoredWidgetDefinitionV1(definition, reference, null)} providedContext={{}}
        recordRevision="socket" appRuntime={runtime} presentation="content" testID="socket-saved" />);
    try {
        await vi.waitFor(() => expect(exactReadEntered).toBe(true));
        expect(screen.getTextContent()).not.toContain('Authenticated saved data');
        await React.act(async () => { exactRead.resolve(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Authenticated saved data'));
        expect(storage.getState().artifacts[definition.id]).toMatchObject({ ownerAccountId: 'viewer', access: 'owner' });
    } finally {
        exactRead.resolve();
        inventory.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
        await screen.unmount();
        await connection.dispose();
    }
});

it.each([['artifact', 'home'], ['artifact', 'project'], ['inline', 'sessionBoard']] as const)('renders a saved builtin daily widget through %s on %s with viewer admission and retires its Resource on authority loss', async (kind, owner) => {
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const native = readWidgetDescriptor(null, { kind: 'builtin', id: 'usage_daily' })!;
    const saved = WidgetDefinitionV1Schema.parse({ v: 1, id: 'daily-copy', name: 'Saved daily usage',
        body: { kind: 'builtin', id: 'usage_daily' }, inputs: native.inputs, inputSchema: native.inputSchema,
        sizeDeclaration: native.sizeDeclaration, provenance: { source: { kind: 'authored' } } });
    const http = createLayoutArtifactHttpBoundary('viewer', { artifactId: saved.id, kind: 'widget-definition.v1',
        defaultLayout: saved, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
    http.seed(saved);
    let total = 15;
    const start = Date.UTC(2026, 9, 10);
    const query = normalizeUsageQuery({ period: { startMs: start, endMs: start + 86_400_000 }, metric: 'tokens', breakdown: [] });
    const reference = kind === 'artifact' ? { kind, artifactId: saved.id } : { kind, definition: saved };
    const instance: WidgetInstanceV1 = { v: 1, id: 'daily-instance', definition: reference,
        bindings: Object.fromEntries(saved.inputs.fields.map(field => [field.path, { kind: 'value', value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) }])) };
    const record = kind === 'inline' ? SessionSystemRecordStoredSchema.parse({ id: 'daily-record',
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: instance.id },
        content: { t: 'plain', v: SessionSurfaceItemV1Schema.parse({ v: 1, title: saved.name, frame: 'card',
            height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'widget', instance } }) },
        revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ', createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' }) : null;
    // Session-scoped choices admit the containing Session through the real HTTP reader.
    const containingSession = createPlainSessionCurrentProjectionRecordFixture({ id: 'destination', metadata: null });
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sessions.board', true)) throw new Error('Expected the Board feature');
    const connection = await restoreServerAccountForTest({ serverUrl: `https://saved-builtin-${owner}.test`, accountId: 'viewer', request: createUsageQueryBatchFetchBoundary(createSessionReadBatchFetchBoundary(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/machines') return Response.json({ machines: [] });
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        if (path === '/v2/sessions/destination') return Response.json({ session: containingSession });
        if (path === '/v2/sessions/destination/system-records/record') return Response.json(SessionSystemRecordStoredReadResponseSchema.parse({
            record: new URL(String(url)).searchParams.get('localId') === instance.id ? record : null }));
        if (path === '/v2/sessions/destination/system-records') return Response.json(SessionSystemRecordStoredPageResponseSchema.parse({ records: record ? [record] : [], nextCursor: null, hasNext: false }));
        if (path !== '/v2/usage/query') return http.request(url, init);
        const tokens = { input: total - 5, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total };
        const cost = { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' };
        return Response.json({ v: 1, totals: { eventCount: 1, tokens, cost }, series: [{ bucketStartMs: start, bucketEndMs: start + 86_400_000, eventCount: 1, tokens, cost }] });
    })) });
    const viewer = getActiveServerAccountScope();
    if (!viewer) throw new Error('Expected current viewer');
    // Shared Session content is an inline copy, never a foreign private Account reference.
    // Session hosts scope their reads to the current viewer; shared content carries no author Account authority.
    const scope: WidgetSurfaceRefV1 = { ...viewer, owner: owner === 'home' ? { kind: owner }
        : owner === 'project' ? { kind: owner, projectId: 'project-one' } : { kind: owner, sessionId: 'destination' } };
    if (kind === 'inline') {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'mcp' as const, serverId: scope.serverId, expectedAccountId: viewer.accountId };
        const catalog = await executor.execute('widgets.catalog.list', { surface: scope }, context);
        expect(catalog).toMatchObject({ ok: true, result: { entries: expect.arrayContaining([
            expect.objectContaining({ definition: reference, instanceCount: 1, availability: 'available' }),
        ]) } });
        const consumer = { kind: 'widget' as const, surface: scope, definition: reference };
        expect(await executor.execute('action.options.resolve', { consumer, fieldPath: 'metric' }, context))
            .toMatchObject({ ok: true, result: { options: expect.arrayContaining([expect.objectContaining({ value: 'tokens' })]) } });
        const forged = { kind: 'inline' as const, definition: { ...saved, name: 'Unpublished replacement' } };
        expect(await executor.execute('action.options.resolve', { consumer: { ...consumer, definition: forged }, fieldPath: 'metric' }, context))
            .toMatchObject({ ok: false, errorCode: 'input_type_consumer_unavailable' });
    }
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    let containingCurrent = true;
    const isCurrent = () => containingCurrent;
    const body = () => <InjectedAuthProvider credentials={connection.credentials}>
        <WidgetSurface scope={scope} admittedViewer={kind === 'inline' ? viewer : undefined} instance={instance} descriptor={describeAuthoredWidgetDefinitionV1(saved, reference)}
            providedContext={{}} appRuntime={runtime} isCurrent={isCurrent} recordRevision="fixture:1" presentation="content" testID="saved-daily" />
    </InjectedAuthProvider>;
    const screen = await renderScreen(body());
    const values = () => screen.tree.root.findAllByType(StackedSeriesChart).flatMap(chart => chart.props.series.flatMap((series: HappierSeries) => series.points.map(point => point.y)));
    let disconnected = false;
    try {
        await flushHookEffects({ cycles: 30 });
        await vi.waitFor(() => expect(values(), JSON.stringify(screen.tree.toJSON())).toContain(15));
        total = 30;
        await React.act(async () => { invalidateUsageQueryResources(); });
        await vi.waitFor(() => expect(values()).toContain(30));
        containingCurrent = false;
        await screen.update(body());
        expect(values()).not.toContain(30);
        containingCurrent = true;
        await screen.update(body());
        await vi.waitFor(() => expect(values()).toContain(30));
        await React.act(async () => { await connection.dispose(); disconnected = true; });
        await vi.waitFor(() => expect(values()).not.toContain(30));
        expect(http.writes).toEqual([]);
    } finally { await screen.unmount(); if (!disconnected) await connection.dispose(); disposeActionLoader(); invalidateUsageQueryResources(); }
});

it.each(['declarative', 'html', 'installed'] as const)('renders a published inline %s through Session Board presence and real WidgetSurface admission', async kind => {
    const { SessionWidgetHost } = await import('@/components/sessions/board/SessionWidgetHost');
    if (kind === 'html') await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const connection = await restoreServerAccountForTest({ serverUrl: `https://session-inline-${kind}.test`,
        serverIdentityId: `srv_session_inline_${kind}`, accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope();
    if (!viewer) throw new Error('Expected current viewer');
    const session = createSessionFixture({ id: 'destination-session', serverId: viewer.serverId,
        access: createSessionAccessFixture('view') });
    storage.getState().applySessions([session]);
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'saved-copy', name: 'Independent result',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
        body: kind === 'declarative' ? { kind, document: { version: 1, root: { kind: 'text', text: 'Published result' } } }
            : kind === 'html' ? { kind, source: artifactHtmlBundleFromBodyV1('<main>Published result</main>'), requestedCapabilities: { network: 'none' } }
            : { kind, surface: { pluginId: 'acme.missing', localId: 'widget' } } });
    const item = SessionSurfaceItemV1Schema.parse({ v: 1, title: definition.name, frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'widget', instance: { v: 1, id: 'published-copy', definition: { kind: 'inline', definition }, bindings: {} } } });
    vi.stubGlobal('location', { origin: 'https://app.happier.dev' });
    const body = (bodyActive: boolean) => <InjectedAuthProvider credentials={connection.credentials}>
        <SessionWidgetHost serverId={viewer.serverId} sessionId="destination-session"
            item={{ itemId: 'published-copy', revision: 'fixture:1', state: { kind: 'ready', item } }}
            resolveSourceAvailability={createSessionBoardSourceAvailabilityResolver({ hostedHtmlRendererAvailable: true })}
            host="details" bodyActive={bodyActive} density="compact" canEdit={false} testID="published-copy" />
    </InjectedAuthProvider>;
    const screen = await renderScreen(body(true));
    try {
        if (kind === 'declarative') await vi.waitFor(() => expect(screen.getTextContent()).toContain('Published result'));
        else if (kind === 'html') {
            await React.act(async () => { await loadPluginUiHostSupport(); });
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(screen.tree.root.findAllByType(HostedHtmlSurfaceAdapter), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
            });
            expect(screen.tree.root.findByType(HostedHtmlSurfaceAdapter).props.source).toEqual(definition.body.kind === 'html' ? definition.body.source : null);
            await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'html-copy-frame' }).length,
                JSON.stringify(screen.tree.root.findAllByType(SurfaceStateCard).map(node => ({
                    kind: node.props.kind, diagnosticCode: node.props.diagnosticCode,
                })))).toBeGreaterThan(0));
            await screen.update(body(false));
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(HostedHtmlSurfaceAdapter)).toHaveLength(0));
            expect(screen.tree.root.findAllByProps({ testID: 'html-copy-frame' })).toHaveLength(0);
        } else {
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(WidgetSurface)).toHaveLength(1));
            expect(screen.tree.root.findAllByType(HostedHtmlSurfaceAdapter)).toHaveLength(0);
            expect(screen.tree.root.findAllByType(SurfaceStateCard).some(node => node.props.kind === 'unavailable')).toBe(true);
        }
        expect(http.writes).toEqual([]);
    } finally { await screen.unmount(); await connection.dispose(); vi.unstubAllGlobals(); }
});

it.each([
    ['follow', 'corePage'], ['pin', 'corePage'], ['pin', 'home'], ['project-follow', 'project'], ['session-follow', 'corePage'], ['pin', 'workBoard'],
] as const)('renders Usage through real %s admission on an unmaterialized %s host', async (bindingKind, host) => {
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const board = createWorkBoardV1({ id: 'board-one', name: 'Overview' });
    const boardHttp = createLayoutArtifactHttpBoundary('viewer', { artifactId: board.id, kind: 'work-board.v1',
        defaultLayout: board, parseLayout: value => WorkBoardV1Schema.parse(value), buildHeader: buildWorkBoardArtifactHeaderV1 });
    boardHttp.seed(board);
    let usageReads = 0;
    const connection = await restoreServerAccountForTest({ serverUrl: `https://usage-${bindingKind}-admission.test`,
        accountId: 'viewer', request: createUsageQueryBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/machines') return Response.json({ machines: [] });
            if (host === 'workBoard' && (path === '/v1/features' || path === '/v1/features/authenticated')) return Response.json(createRootLayoutFeaturesResponse());
            if (host === 'workBoard' && path.startsWith(`/v1/artifacts/${board.id}`)) return boardHttp.request(url, init);
            if (path !== '/v2/usage/query') return http.request(url, init);
            usageReads += 1;
            const totals: UsageAnalyticsQueryResponse['totals'] = { eventCount: 1,
                tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
                cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } };
            return Response.json({ v: 1, totals, breakdowns: { agent: [{ key: 'codex', ...totals }] } });
        }) });
    const account = getActiveServerAccountScope();
    if (!account) throw new Error('Expected current viewer Account');
    const scope: WidgetSurfaceRefV1 = { ...account, owner: host === 'home' ? { kind: 'home' }
        : host === 'project' ? { kind: 'project', projectId: 'project-one' }
        : host === 'workBoard' ? { kind: 'workBoard', boardId: 'board-one' }
        : { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'overview' } };
    const query = normalizeUsageQuery({ period: host === 'workBoard' ? { relative: '30days' } : { startMs: 1000 }, agents: bindingKind === 'pin' ? ['codex'] : [], metric: 'tokens',
        projects: host === 'project' ? ['project-one'] : [], session: bindingKind === 'session-follow' ? ['session-one'] : null });
    const definition = { kind: 'builtin', id: 'usage_period_summary' } as const;
    const descriptor = readWidgetDescriptor(null, definition)!;
    const bindings: WidgetInputBindingsV1 = Object.fromEntries(descriptor.inputs!.fields.map(field => [field.path,
        (bindingKind === 'follow' || bindingKind === 'session-follow') && field.contextMode === 'follow'
            || bindingKind === 'project-follow' && field.path === 'projects' ? { kind: 'context', slot: field.path }
            : { kind: 'value', value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) }]));
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime() };
    let layoutCurrent = true;
    let layoutPending = false;
    const body = (context: ReturnType<typeof readUsageWidgetPageContext>) => <InjectedAuthProvider credentials={connection.credentials}>
        <WidgetSurface scope={scope} instance={{ v: 1, id: 'usage-admission', definition, bindings }} descriptor={descriptor}
            providedContext={context} appRuntime={runtime} recordRevision="fixture:1" presentation="content" testID="usage-admission"
            isCurrent={() => layoutCurrent} isReadPending={() => layoutPending} />
    </InjectedAuthProvider>;
    const pageContext = readUsageWidgetPageContext(readUsageWidgetPageScope(query));
    const providedContext = host === 'home' ? {} : host === 'project' ? { projects: pageContext.projects! } : pageContext;
    if (host === 'workBoard') {
        await getServerFeaturesSnapshot({ serverId: account.serverId });
        storage.getState().applyMachines([createMachineFixture({ id: 'new-relay', activeAt: Date.now(), access: {
            custodian: { accountId: account.accountId, displayName: 'Viewer' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
        } })]);
        recordMachineRequestFailed({ ...account, machineId: 'new-relay' });
        expect(resolveUiAccountActionFallbackMachineId(account)).toBeNull();
    }
    const screen = await renderScreen(body(providedContext));
    let restoreAppearance: (() => void) | undefined;
    try {
        await flushHookEffects({ cycles: 30 });
        await vi.waitFor(() => {
            expect(screen.tree.root.findAllByType(ConfiguredWidgetRefusal).map(node => node.props.resolution)).toEqual([]);
            expect(screen.tree.root.findAllByType(HappierDataMetric).map(node => node.props.value)).toContain(15);
        });
        if (host === 'workBoard') {
            const metrics = screen.tree.root.findAllByType(HappierDataMetric);
            // A native Account input does not acquire Machine identity merely because
            // an unrelated daemon becomes reachable before an appearance render.
            await React.act(async () => { recordMachineRequestSucceeded({ ...account, machineId: 'new-relay' }); });
            expect(resolveUiAccountActionFallbackMachineId(account)).toBe('new-relay');
            await flushHookEffects({ cycles: 30 });
            const reads = usageReads;
            const runtime = Unistyles.useUnistyles();
            const themeBoundary = vi.spyOn(Unistyles, 'useUnistyles');
            restoreAppearance = () => { themeBoundary.mockRestore(); };
            for (const theme of [darkTheme, lightTheme]) {
                themeBoundary.mockReturnValue({ ...runtime, theme });
                await screen.update(body(providedContext));
                await flushHookEffects({ cycles: 10 });
                expect(screen.tree.root.findAllByType(ConfiguredWidgetRefusal)).toEqual([]);
                const currentMetrics = screen.tree.root.findAllByType(HappierDataMetric);
                expect(currentMetrics).toHaveLength(metrics.length);
                currentMetrics.forEach((metric, index) => expect(metric).toBe(metrics[index]));
                expect(usageReads).toBe(reads);
            }
        }
        if (bindingKind === 'follow') {
            // The layout keeps its admitted context while its Artifact is reread.
            // That observation must not unmount the already populated Usage Resource.
            const metrics = screen.tree.root.findAllByType(HappierDataMetric);
            const reads = usageReads;
            layoutCurrent = false;
            layoutPending = true;
            await screen.update(body(providedContext));
            await flushHookEffects({ cycles: 10 });
            const refreshingMetrics = screen.tree.root.findAllByType(HappierDataMetric);
            expect(refreshingMetrics).toHaveLength(metrics.length);
            refreshingMetrics.forEach((metric, index) => expect(metric).toBe(metrics[index]));
            expect(usageReads).toBe(reads);
            layoutCurrent = true;
            layoutPending = false;
            // The page can retain a selected Agent absent from this period's choice inventory.
            const changed = normalizeUsageQuery({ ...query, agents: ['claude'] });
            await screen.update(body(readUsageWidgetPageContext(readUsageWidgetPageScope(changed))));
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(ConfiguredWidgetRefusal)).toEqual([]));
            expect(screen.tree.root.findAllByType(HappierDataMetric).map(node => node.props.value)).toContain(15);
        }
        expect(http.writes).toEqual([]);
    } finally {
        restoreAppearance?.(); await screen.unmount(); await connection.dispose(); disposeActionLoader(); invalidateUsageQueryResources();
    }
});

it('consumes a live U5 widget in the generic Session surface through ordinary usage Resource admission', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    let total = 15;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://session-usage-visual.test',
        serverIdentityId: 'srv_session_usage_visual', accountId: 'viewer', request: createUsageQueryBatchFetchBoundary(async (url, init) => {
            if (new URL(String(url)).pathname !== '/v2/usage/query') return http.request(url, init);
            const value: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
                tokens: { input: total - 5, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
                cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } };
            return Response.json(value);
        }) });
    const account = getActiveServerAccountScope();
    if (!account) throw new Error('Expected current viewer Account');
    const scope: WidgetSurfaceRefV1 = { ...account, owner: { kind: 'sessionBoard', sessionId: 'session-one' } };
    const query = normalizeUsageQuery({ period: { startMs: 1000 }, metric: 'tokens', breakdown: [] });
    const definition = { kind: 'builtin', id: 'usage_period_summary' } as const;
    const descriptor = readWidgetDescriptor(null, definition);
    if (!descriptor?.inputs) throw new Error('Expected U5 widget input descriptor');
    const bindings: WidgetInputBindingsV1 = {};
    for (const field of descriptor.inputs.fields) {
        bindings[field.path] = { kind: 'value', value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) };
    }
    const instance: WidgetInstanceV1 = { v: 1, id: 'live-usage', definition, bindings };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime() };
    const screen = await renderScreen(<InjectedAuthProvider credentials={connection.credentials}>
        <WidgetSurface scope={scope} instance={instance} descriptor={descriptor}
            providedContext={{}} appRuntime={runtime} recordRevision="fixture:1" presentation="content" testID="live-usage" />
    </InjectedAuthProvider>);
    const shownValues = () => screen.tree.root.findAllByType(HappierDataMetric).map(node => node.props.value);
    let disconnected = false;
    try {
        await flushHookEffects({ cycles: 30 });
        await vi.waitFor(() => expect(shownValues(), JSON.stringify(screen.tree.toJSON())).toContain(15));
        total = 30;
        await React.act(async () => { invalidateUsageQueryResources(); });
        await flushHookEffects({ cycles: 30 });
        await vi.waitFor(() => expect(shownValues()).toContain(30));
        await React.act(async () => { await connection.dispose(); disconnected = true; });
        await vi.waitFor(() => expect(shownValues()).not.toContain(30));
    } finally { await screen.unmount(); if (!disconnected) await connection.dispose(); invalidateUsageQueryResources(); }
});

it('retains exact WorkBoard option admission across delayed responsive remounts and withdraws it on Account retirement', async () => {
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const board = createWorkBoardV1({ id: 'responsive-board', name: 'Launch week' });
    const boardHttp = createLayoutArtifactHttpBoundary('viewer', { artifactId: board.id, kind: 'work-board.v1',
        defaultLayout: board, parseLayout: value => WorkBoardV1Schema.parse(value), buildHeader: buildWorkBoardArtifactHeaderV1 });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://responsive-board-options.test', accountId: 'viewer',
        request: (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/machines') return Promise.resolve(Response.json({ machines: [] }));
            if (path.startsWith(`/v1/artifacts/${board.id}`)) return boardHttp.request(url, init);
            return http.request(url, init);
        } });
    const account = getActiveServerAccountScope();
    if (!account) throw new Error('Expected the restored WorkBoard viewer');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const scope: WidgetSurfaceRefV1 = { ...account, owner: { kind: 'workBoard', boardId: board.id } };
    const definition = { kind: 'builtin', id: 'usage_flow' } as const;
    let descriptor = readWidgetDescriptor(null, definition)!;
    const query = normalizeUsageQuery({ period: { relative: '30days' }, metric: 'tokens', breakdown: [] });
    const instance: WidgetInstanceV1 = { v: 1, id: 'daily', definition,
        bindings: Object.fromEntries(descriptor.inputs!.fields.map(field => [field.path,
            field.path === 'period' ? { kind: 'context', slot: 'period' }
                // A presentation-only field (the flow Style) is not a query path; bind its first declared choice.
                : { kind: 'value', value: StrictJsonValueSchema.parse(readInputPath(query, field.path) === undefined
                    ? field.options?.[0]?.value : readInputPath(query, field.path)) }])) };
    const storedBoard = WorkBoardV1Schema.parse({ ...board, widgets: [{ kind: 'widget', ref: { surface: scope, instanceId: instance.id }, instance, size: 'medium' }] });
    boardHttp.seed(storedBoard);
    const persistence = createWorkBoardArtifactBoundary({ v: 1, boards: [storedBoard] });
    const store = createWorkBoardAccountStore(persistence.transport, () => lifetime?.isCurrent() === true);
    // The canvas is an open view of this Board: an idle store reads no Board body without that demand.
    const releaseBoardView = store.retainView(() => () => {}, `board:${board.id}`);
    await store.refresh();
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: account.serverId, platform: 'web' as const, accountLifetime: lifetime };
    const observed: ConfiguredWidgetTargetResolution[] = [];
    const instances: WidgetInstanceV1[] = [];
    let period = StrictJsonValueSchema.parse(query.period);
    function Probe() {
        // Both BoardCanvas and BoardByStatus receive this canonical placement unchanged.
        const widgets = useBoardWidgets(store.getDisplayedBoard(board.id)!);
        const instance = widgets[0]!.instance;
        instances.push(instance);
        const resolution = useConfiguredWidgetTarget({ scope, instance, descriptor, providedContext: { period: [period] }, appRuntime: runtime });
        observed.push(resolution);
        return null;
    }
    const screen = await renderScreen(<Probe key="desktop" />);
    let disconnected = false;
    try {
        await vi.waitFor(() => expect(observed.at(-1)?.status).toBe('ready'));
        for (const layout of ['phone', 'desktop']) {
            // Canvas has no body subscriber until its new measured span exists.
            await screen.update(<></>);
            await flushHookEffects({ cycles: 2 });
            const before = observed.length;
            await screen.update(<Probe key={layout} />);
            await flushHookEffects({ cycles: 2 });
            expect(observed.slice(before).map(state => state.status)).not.toContain('loading');
            expect(instances.at(-1)).toBe(instances[0]);
        }
        await screen.update(<></>);
        await flushHookEffects({ cycles: 2 });
        period = { relative: '7days' };
        const beforeChangedInput = observed.length;
        await screen.update(<Probe key="changed-context" />);
        // The new context asks for its own choices; the stored value keeps rendering while they load.
        expect(observed.slice(beforeChangedInput).map(state => state.status)).not.toContain('loading');
        await vi.waitFor(() => expect(observed.at(-1)?.status).toBe('ready'));
        await screen.update(<></>);
        await flushHookEffects({ cycles: 2 });
        descriptor = { ...descriptor, inputs: { ...descriptor.inputs!, fields: descriptor.inputs!.fields.map(field =>
            field.path === 'period' ? { ...field, title: 'Reporting period' } : field) } };
        const beforeChangedDeclaration = observed.length;
        await screen.update(<Probe key="changed-declaration" />);
        expect(observed.slice(beforeChangedDeclaration).map(state => state.status)).not.toContain('loading');
        await vi.waitFor(() => expect(observed.at(-1)?.status).toBe('ready'));
        await screen.update(<></>);
        await flushHookEffects({ cycles: 2 });
        await React.act(async () => { await connection.dispose(); disconnected = true; });
        await screen.update(<Probe key="retired" />);
        expect(observed.at(-1)?.status).not.toBe('ready');
    } finally { await screen.unmount(); releaseBoardView(); store.retire(); if (!disconnected) await connection.dispose(); disposeActionLoader(); }
});

it('shows its stored value without asking for its choices', async () => {
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const http = createHomeHubArtifactHttpBoundary('actor');
    const requestedPaths: string[] = [];
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://usage-widget-options.test', accountId: 'actor',
        request: async (url, init) => { requestedPaths.push(new URL(String(url)).pathname); return http.request(url, init); } });
    const scope: WidgetSurfaceRefV1 = { serverId: connection.home.id, accountId: 'actor', owner: { kind: 'home' } };
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'options-reader', name: 'Options reader',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'home', title: 'Home', widget: 'select', optionsSourceId: 'sessions.spawn.servers.available' }] },
        inputSchema: { type: 'object', properties: { home: { type: 'string' } }, additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'A declared options reader' } } } });
    const reference = { kind: 'inline' as const, definition };
    const instance: WidgetInstanceV1 = { v: 1, id: 'options', definition: reference, bindings: { home: { kind: 'value', value: connection.home.id } } };
    const descriptor = describeAuthoredWidgetDefinitionV1(definition, reference, null);
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const observed: ConfiguredWidgetTargetResolution[] = [];
    const hook = await renderHook(() => {
        const state = useConfiguredWidgetTarget({ scope, instance, descriptor,
            providedContext: {}, appRuntime: runtime });
        observed.push(state);
        return state;
    });
    try {
        // Choices are needed to pick a value, not to show one: only the editor discovers them (c34caf21d10).
        expect(observed[0]).toMatchObject({ status: 'ready' });
        await flushHookEffects({ cycles: 3 });
        expect(requestedPaths.filter(path => path.includes('/v1/actions/inputs'))).toEqual([]);
        expect(observed.every(state => state.status === 'ready')).toBe(true);
    } finally { await hook.unmount(); await connection.dispose(); disposeActionLoader(); }
});

it('shows its stored value from the retained runtime even when its saved input would need a choices read', async () => {
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const http = createHomeHubArtifactHttpBoundary('actor');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://offline-widget-options.test', accountId: 'actor', request: http.request });
    const scope: WidgetSurfaceRefV1 = { serverId: connection.home.id, accountId: 'actor', owner: { kind: 'home' } };
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'offline-options', name: 'Offline options',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'home', title: 'Home', widget: 'select', optionsSourceId: 'sessions.spawn.servers.available' }] },
        inputSchema: { type: 'object', properties: { home: { type: 'string' } }, additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'A declared options reader' } } } });
    const reference = { kind: 'inline' as const, definition };
    const instance: WidgetInstanceV1 = { v: 1, id: 'options', definition: reference, bindings: { home: { kind: 'value', value: connection.home.id } } };
    const descriptor = describeAuthoredWidgetDefinitionV1(definition, reference, null);
    // The daemon is unreachable and only the retained snapshot remains: no choices read is demanded, and none is needed.
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'retainedOffline' as const,
        unavailableReasonCode: 'plugin_machine_unreachable', interactionEnabled: false, machineId: null, serverId: null, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime() };
    const hook = await renderHook(() => useConfiguredWidgetTarget({ scope, instance, descriptor, providedContext: {}, appRuntime: runtime }));
    try {
        await flushHookEffects({ cycles: 3 });
        expect(hook.getCurrent()).toMatchObject({ status: 'ready' });
    } finally { await hook.unmount(); await connection.dispose(); disposeActionLoader(); }
});

it('renders an HTML copy through the shared sandbox with its copied policy and retires on lost viewer admission', async () => {
    const http = createHomeHubArtifactHttpBoundary('viewer');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://html-widget-copy.test', serverIdentityId: 'srv_html-widget-home', accountId: 'viewer', request: http.request });
    // The advertised identity adopts the routing slug. Layout admission uses
    // the canonical Account scope, not the earlier profile's transport alias.
    const viewer = getActiveServerAccountScope();
    if (!viewer) throw new Error('Expected restored viewer Account');
    const scope: WidgetSurfaceRefV1 = { ...viewer, owner: { kind: 'home' } };
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'html', name: 'HTML copy',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
        provenance: { source: { kind: 'authored' } }, networkOverride: { network: 'none' },
        body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Saved HTML</main>'), requestedCapabilities: { network: 'open', actions: ['session.board.get'] } } });
    const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'inline', definition }, bindings: {} };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    let current = true;
    const body = () => <WidgetSurface scope={scope} instance={instance} descriptor={null} providedContext={{}}
        appRuntime={runtime} presentation="content" recordRevision="copy-revision" isCurrent={() => current} testID="html-copy" />;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    vi.stubGlobal('location', { origin: 'https://app.happier.dev' });
    try {
        screen = await renderScreen(body());
        await vi.waitFor(() => expect(screen!.tree.root.findAllByType(HostedHtmlSurfaceAdapter)).toHaveLength(1));
        const adapter = screen.tree.root.findByType(HostedHtmlSurfaceAdapter);
        expect(adapter.props.requestedCapabilities).toEqual({ actions: ['session.board.get'], network: 'none' });
        await React.act(async () => { await loadPluginUiHostSupport(); });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(screen!.tree.root.findAllByProps({ testID: 'html-copy-frame' }).length,
                JSON.stringify(screen!.tree.toJSON())).toBeGreaterThan(0);
        });
        instance.networkOverride = { networkOrigins: ['https://copy.example.com'] };
        await screen.update(body());
        expect(screen.tree.root.findByType(HostedHtmlSurfaceAdapter).props.requestedCapabilities).toEqual({ actions: ['session.board.get'], networkOrigins: ['https://copy.example.com'] });
        // Admission and the approval read the body's request; one inside the file bundle asks for nothing.
        instance.definition = { kind: 'inline', definition: WidgetDefinitionV1Schema.parse({ ...definition, body: { kind: 'html', source: {
            ...artifactHtmlBundleFromBodyV1('<main>Saved HTML</main>'), requestedCapabilities: { hostMethods: ['executeAction'], actions: ['session.archive'] } } } }) };
        await screen.update(body());
        expect(screen.tree.root.findByType(HostedHtmlSurfaceAdapter).props.requestedCapabilities).toEqual({ networkOrigins: ['https://copy.example.com'] });
        current = false;
        await screen.update(body());
        expect(screen.tree.root.findAllByProps({ testID: 'html-copy-frame' })).toHaveLength(0);
    } finally { await screen?.unmount(); await connection.dispose(); vi.unstubAllGlobals(); }
});

it('validates the native Usage Limits input once per configured render', async () => {
    const http = createHomeHubArtifactHttpBoundary('actor');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://native-usage-limits.test', accountId: 'actor', request: http.request });
    const definition = { kind: 'builtin', id: 'usage_capacity' } as const;
    const builtin = readWidgetDescriptor(null, definition)!;
    const scope: WidgetSurfaceRefV1 = { serverId: connection.home.id, accountId: 'actor', owner: { kind: 'home' } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'hub:builtin:usage_capacity', definition,
        bindings: proposeWidgetInputDefaultBindingsV1(builtin) };
    let schemaReads = 0;
    let resolutions = 0;
    const descriptor: WidgetCandidate = { ...builtin,
        get inputSchema() {
            schemaReads++;
            return builtin.inputSchema;
        },
    };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'ios' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    const hook = await renderHook(() => {
        resolutions++;
        return useConfiguredWidgetTarget({ scope, instance, descriptor, providedContext: { period: [7] }, appRuntime: runtime });
    });
    try {
        expect(hook.getCurrent()).toMatchObject({ status: 'ready' });
        expect(schemaReads / resolutions).toBe(1);
    } finally { await hook.unmount(); await connection.dispose(); }
});

it('retains an admitted native body during layout refresh and removes it when its Account read retires', async () => {
    const http = createHomeHubArtifactHttpBoundary('actor');
    const connection = await restoreServerAccountForTest({ serverUrl: 'http://native-app-widget.test', accountId: 'actor', request: http.request });
    const scope: WidgetSurfaceRefV1 = { serverId: connection.home.id, accountId: 'actor', owner: { kind: 'home' } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'app-copy', definition: { kind: 'builtin', id: 'session_summary' }, bindings: { period: { kind: 'value', value: 7 } } };
    const descriptor: WidgetCandidate = { ...readWidgetDescriptor(null, instance.definition)!, target: 'app',
        inputs: { fields: [{ path: 'period', title: 'Period', widget: 'integer', required: true }] },
        inputSchema: { type: 'object', properties: { period: { type: 'integer' } }, required: ['period'], additionalProperties: false } };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    let current = false;
    let pending = true;
    let shownScope: WidgetSurfaceRefV1 = scope;
    const body = () => <WidgetSurface scope={shownScope} instance={instance} descriptor={descriptor}
        providedContext={{}} appRuntime={runtime} presentation="content" recordRevision="same-instance" isCurrent={() => current} isReadPending={() => pending}
        reference={<Text testID="native-app-read">7 days</Text>} testID="native-app-widget" />;
    const screen = await renderScreen(body());
    try {
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-read' })).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-widget-state-rows' }).length).toBeGreaterThan(0);
        current = true;
        pending = false;
        await screen.update(body());
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-read' }).length).toBeGreaterThan(0);
        const compare = vi.spyOn(strictJsonValue, 'sameStrictJsonValue');
        const scopes = new Set<unknown>([scope]);
        let comparisons: number;
        try {
            for (let render = 0; render < 5; render++) {
                shownScope = { ...scope };
                scopes.add(shownScope);
                await screen.update(body());
            }
            comparisons = compare.mock.calls.filter(([left, right]) => scopes.has(left) && scopes.has(right)).length;
        } finally { compare.mockRestore(); }
        current = false;
        pending = true;
        await screen.update(body());
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-read' }).length).toBeGreaterThan(0);
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-widget-state-rows' })).toHaveLength(0);
        expect(screen.tree.root.findAllByType(SurfaceStateCard)).toHaveLength(0);
        shownScope = { ...scope, owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'overview' } };
        await screen.update(body());
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-read' })).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-widget-state-rows' }).length).toBeGreaterThan(0);
        shownScope = scope;
        await screen.update(body());
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-read' })).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'native-app-widget-state-rows' }).length).toBeGreaterThan(0);
        pending = false;
        await screen.update(body());
        expect(screen.tree.root.findByType(SurfaceStateCard).props.kind).toBe('unavailable');
        current = true;
        await screen.update(body());
        expect(screen.getTextContent()).toContain('7 days');
        current = false;
        pending = true;
        shownScope = { ...scope, accountId: 'another-account' };
        await screen.update(body());
        expect(screen.getTextContent()).not.toContain('7 days');
        expect(comparisons).toBe(0);
    } finally { await screen.unmount(); await connection.dispose(); }
});

it('does not mount native readers while the containing document admission is suspended', async () => {
    const http = createHomeHubArtifactHttpBoundary('actor');
    const connection = await restoreServerAccountForTest({ serverUrl: 'http://native-widget.test', accountId: 'actor', request: http.request });
    const checkout = { id: 'checkout', serverId: connection.home.id, machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout] });
    const scope: WidgetSurfaceRefV1 = { serverId: connection.home.id, accountId: 'actor', owner: { kind: 'project', projectId: 'project' } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'about', definition: { kind: 'builtin', id: 'project_about' },
        bindings: { checkout: { kind: 'context', slot: 'checkout' } } };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: 'machine', serverId: connection.home.id, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime() };
    let current = true;
    let groupBindings: WidgetInputBindingsV1 | undefined;
    const body = () => <WidgetSurface scope={scope} instance={instance} descriptor={readWidgetDescriptor(null, instance.definition)}
        providedContext={{ checkout: [checkout] }} appRuntime={runtime} presentation="content" recordRevision="same-instance"
        groupBindings={groupBindings}
        isCurrent={() => current} testID="native-widget" />;
    const screen = await renderScreen(body());
    try {
        expect(screen.tree.root.findAllByType(ProjectBuiltinWidgetBody)).toHaveLength(1);
        groupBindings = { checkout: { kind: 'value', value: { ...checkout, rootPath: '/forged' } } };
        await screen.update(body());
        expect(screen.tree.root.findAllByType(ProjectBuiltinWidgetBody)).toHaveLength(0);
        groupBindings = { checkout: { kind: 'value', value: checkout } };
        await screen.update(body());
        expect(screen.tree.root.findAllByType(ProjectBuiltinWidgetBody)).toHaveLength(1);
        current = false;
        await screen.update(body());
        expect(screen.tree.root.findAllByType(ProjectBuiltinWidgetBody)).toHaveLength(0);
        current = true;
        await screen.update(body());
        expect(screen.tree.root.findAllByType(ProjectBuiltinWidgetBody)).toHaveLength(1);
    } finally { await screen.unmount(); await connection.dispose(); }
});

/** The guest side of the shared frame bridge, read from the physical engine the frame received. */
function readGuestFrame(frame: Record<string, unknown>) {
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_caller_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const bridge = frame.webMessageBridge as { onMessage: (event: MessageEvent, receipt: { consumeTransientActivation: () => boolean }) => unknown };
    let sequence = 0;
    const send = (kind: string, payload: unknown) => bridge.onMessage(
        { data: { version: 1, identity, sequence: ++sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => false });
    return { identity, send };
}

it.each([
    // A viewer who is not the owner always gets the foreign audience, even where only the owner can write.
    ['HTML on another Account\'s view-only shared surface', 'foreign-account', true],
    ['HTML on a Board of a Session the viewer does not own', 'foreign-session', true],
    // An editor of a surface or a library definition can write the HTML its owner then opens.
    ['the owner\'s own HTML on their own surface another Account can edit', 'own-editable-surface', true],
    ['saved HTML on a Project dashboard another Account can edit', 'own-editable-surface-saved', true],
    ['the owner\'s HTML from a library definition shared for editing', 'own-shared-definition', true],
    ['the owner\'s own HTML on their own Work Board that an editor can write', 'own-shared-work-board', true],
    ['the owner\'s own HTML on their own Work Board whose writers are unknown', 'own-unknown-work-board', true],
    // View-only and public-link shares: nobody else can change the HTML, so it keeps the owner's audience.
    ['the owner\'s own HTML on their own view-only or public-link shared surface', 'own-view-only-surface', false],
    ['the owner\'s HTML from a library definition shared view-only', 'own-view-shared-definition', false],
    // A former editor's HTML stays foreign after a downgrade to view or a full revoke (S5 F1).
    ['the owner\'s HTML from a library definition an editor wrote, now view-only', 'own-downgraded-definition', true],
    ['the owner\'s HTML from a library definition an editor wrote, now revoked', 'own-revoked-definition', true],
    ['the owner\'s own HTML on their own view-only shared Work Board', 'own-view-only-work-board', false],
    ['the viewer\'s own HTML on their own surface', 'own-account', false],
    ['the viewer\'s own HTML from their own private library definition', 'own-private-definition', false],
    ['the viewer\'s own HTML on their own Session Board', 'own-session', false],
] as const)('classifies %s into the foreign-HTML Action audience only when someone else owns or can write it', async (_label, shape, foreign) => {
    const listedSession = createPlainSessionCurrentProjectionRecordFixture({ id: 'listed-session' });
    let listReads = 0;
    const http = createHomeHubArtifactHttpBoundary('viewer', undefined, {
        sessionList: query => {
            if (query.get('limit') !== '1') return [];
            listReads += 1;
            return [listedSession];
        },
    });
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'html', name: 'Session reader',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Sessions</main>'),
            requestedCapabilities: { network: 'open', hostMethods: ['context', 'executeAction'], actions: ['session.list'] } } });
    const rosterHeld = createDeferred<void>();
    let rosterReads = 0;
    const library = shape === 'own-editable-surface-saved' || shape === 'own-shared-definition' || shape === 'own-view-shared-definition' || shape === 'own-private-definition'
        || shape === 'own-downgraded-definition' || shape === 'own-revoked-definition'
        ? createLayoutArtifactHttpBoundary('viewer', { artifactId: definition.id, kind: 'widget-definition.v1',
            defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value), buildHeader: buildWidgetDefinitionArtifactHeaderV1 })
        : null;
    library?.seed(definition);
    // The owner granted an editor access to the saved definition; its grant roster is the server's sharing fact.
    if (shape === 'own-shared-definition' || shape === 'own-view-shared-definition' || shape === 'own-downgraded-definition') library?.setGrants([{ principal: { kind: 'team', teamId: 'studio' },
        accessLevel: shape === 'own-shared-definition' ? 'edit' : 'view', createdByAccountId: 'viewer', createdAt: 1, display: { name: 'Studio' } }]);
    // The server marked the definition when the editor wrote it; a grant change does not clear the mark.
    if (shape === 'own-downgraded-definition' || shape === 'own-revoked-definition') library?.setWrittenByOthers(true);
    const connection = await restoreServerAccountForTest({ serverUrl: `https://html-audience-${shape}.test`, serverIdentityId: `srv_html-audience-${shape}`, accountId: 'viewer',
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (shape === 'own-editable-surface-saved' && path.endsWith('/access/grants')) {
                rosterReads += 1;
                await rosterHeld.promise;
            }
            return library && path.startsWith('/v1/artifacts') ? library.request(input, init) : http.request(input, init);
        } });
    const viewer = getActiveServerAccountScope();
    if (!viewer) throw new Error('Expected restored viewer Account');
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    storage.setState(state => ({ sessions: { ...state.sessions, board: createSessionFixture({ id: 'board', serverId: viewer.serverId,
        access: createSessionAccessFixture(shape === 'foreign-session' ? 'edit' : 'owner') }) } }));
    // Account A's shared Project dashboard, read by viewer B: the layout host admits B and keeps A as the surface Account.
    const scope: WidgetSurfaceRefV1 = shape === 'foreign-account' ? { serverId: viewer.serverId, accountId: 'owner-a', owner: { kind: 'project', projectId: 'shared' } }
        : shape === 'foreign-session' || shape === 'own-session' ? { ...viewer, owner: { kind: 'sessionBoard', sessionId: 'board' } }
        : shape === 'own-shared-work-board' ? { ...viewer, owner: { kind: 'workBoard', boardId: 'edited-board' } }
        : shape === 'own-view-only-work-board' ? { ...viewer, owner: { kind: 'workBoard', boardId: 'viewed-board' } }
        : shape === 'own-unknown-work-board' ? { ...viewer, owner: { kind: 'workBoard', boardId: 'unknown-board' } }
        : { ...viewer, owner: { kind: 'project', projectId: 'mine' } };
    // WidgetArea hands over its read's fact; the Work Board store learns it from the same read that delivers the body.
    let othersCanWrite = shape === 'own-editable-surface' || shape === 'own-editable-surface-saved' ? true : shape === 'own-view-only-surface' || shape === 'foreign-account' ? false : undefined;
    if (scope.owner.kind === 'workBoard') {
        const persistence = createWorkBoardArtifactBoundary({ v: 1, boards: ['edited-board', 'viewed-board', 'unknown-board', 'private-board']
            .map(id => createWorkBoardV1({ id, name: id })) });
        persistence.rows.set('edited-board', { ...persistence.rows.get('edited-board')!, shared: true, othersCanWrite: true });
        persistence.rows.set('viewed-board', { ...persistence.rows.get('viewed-board')!, shared: true, othersCanWrite: false });
        const { othersCanWrite: _unknown, ...unknown } = { ...persistence.rows.get('unknown-board')!, shared: true };
        persistence.rows.set('unknown-board', unknown);
        const store = createWorkBoardAccountStore(persistence.transport, () => true);
        const releaseViews = ['edited-board', 'viewed-board', 'unknown-board', 'private-board'].map(id => store.retainView(() => () => {}, `board:${id}`));
        await store.refresh();
        await vi.waitFor(() => expect(['edited-board', 'viewed-board', 'unknown-board', 'private-board'].map(id => store.isBoardWritableByOthers(id)))
            .toEqual([true, false, true, false]));
        // BoardScreen counts a Board it has not read yet as writable by others.
        othersCanWrite = store.isBoardWritableByOthers(scope.owner.boardId) !== false;
        for (const release of releaseViews) release();
    }
    const instance: WidgetInstanceV1 = { v: 1, id: 'reader', bindings: {},
        definition: library ? { kind: 'artifact', artifactId: definition.id } : { kind: 'inline', definition } };
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime() };
    vi.stubGlobal('location', { origin: 'https://app.happier.dev' });
    frames.length = 0;
    // Resolve the real guest bootstrap first so a cold transform is not mistaken for a pending frame.
    await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
    // The layout host admits the shared fact with the surface it read (WidgetArea from its read; Work Boards from theirs).
    const screen = await renderScreen(<WidgetSurface scope={scope} admittedViewer={viewer} instance={instance} descriptor={null} providedContext={{}}
        othersCanWrite={othersCanWrite}
        appRuntime={runtime} presentation="content" recordRevision="reader:1" isCurrent={() => true} testID="html-audience" />);
    try {
        await React.act(async () => { await loadPluginUiHostSupport(); });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(frames.length, JSON.stringify(screen.tree.toJSON())).toBeGreaterThan(0);
        }, { timeout: 10_000 });
        if (shape === 'own-editable-surface-saved') expect(rosterReads).toBe(0);
        const guest = readGuestFrame(frames.at(-1)!);
        let result: unknown;
        await React.act(async () => {
            await guest.send('ready', { ready: true });
            await guest.send('hostApi', { wireVersion: 1, kind: 'negotiate', identity: guest.identity, apiRange: '^1.0.0' });
            result = await guest.send('hostApi', { wireVersion: 1, kind: 'request', identity: guest.identity, requestId: 'list',
                method: 'executeAction', payload: { action: 'session.list', input: { limit: 1 } } });
        });
        if (foreign) {
            expect(result).toMatchObject({ kind: 'result', payload: { kind: 'error', error: { code: 'action_disabled' } } });
            expect(listReads).toBe(0);
        } else {
            expect(result).toMatchObject({ kind: 'result', payload: { kind: 'result', result: {
                sessions: [{ id: listedSession.id }],
            } } });
        }
    } finally {
        rosterHeld.resolve(); await screen.unmount(); await connection.dispose(); disposeActionLoader(); vi.unstubAllGlobals(); }
});

it.each([
    ['visual', undefined, false], ['visual', true, true], ['widget', undefined, false], ['widget', true, true],
] as const)('gives a Board %s with HTML the owner\'s Actions unless another person wrote it (%s)', async (shape, fromAnotherPerson, foreign) => {
    const listedSession = createPlainSessionCurrentProjectionRecordFixture({ id: 'listed-session' });
    let listReads = 0;
    const http = createHomeHubArtifactHttpBoundary('viewer', undefined, { sessionList: query => {
        if (query.get('limit') !== '1') return [];
        listReads += 1;
        return [listedSession];
    } });
    const connection = await restoreServerAccountForTest({ serverUrl: `https://board-html-${shape}-${foreign}.test`,
        serverIdentityId: `srv_board-html-${shape}-${foreign}`, accountId: 'viewer', request: http.request });
    const viewer = getActiveServerAccountScope();
    if (!viewer) throw new Error('Expected restored viewer Account');
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const session = createSessionFixture({ id: 'board', serverId: viewer.serverId, access: createSessionAccessFixture('owner') });
    storage.setState(state => ({ sessions: { ...state.sessions, board: session } }));
    const html = { source: artifactHtmlBundleFromBodyV1('<main>Sessions</main>'),
        requestedCapabilities: { hostMethods: ['context', 'executeAction'], actions: ['session.list'] } };
    const item = SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Sessions', frame: 'card', height: { mode: 'auto', fallback: 'regular' }, fromAnotherPerson,
        source: shape === 'visual' ? { kind: 'hostedHtml', ...html } : { kind: 'widget', instance: { v: 1, id: 'reader', bindings: {},
            definition: { kind: 'inline', definition: { v: 1, id: 'html', name: 'Sessions', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
                inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
                body: { kind: 'html', ...html } } } } } });
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: null, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
        clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
    function BoardItem() {
        const callerHostedHtmlRuntime = useSessionCallerHostedHtmlRuntime(viewer!.serverId, session.id, runtime);
        return <SessionWidgetHost sessionId={session.id} serverId={viewer!.serverId} session={session} host="details" density="full" canEdit
            item={{ itemId: 'reader', revision: 'revision-1', state: { kind: 'ready', item } }} heightBounds={{ min: 96, max: 520 }}
            callerHostedHtmlRuntime={callerHostedHtmlRuntime ?? undefined} resolveSourceAvailability={() => ({ kind: 'available' })} testID="board-html" />;
    }
    vi.stubGlobal('location', { origin: 'https://app.happier.dev' });
    frames.length = 0;
    await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={runtime}><BoardItem /></AppShellPluginUiProjectionValueProvider>);
    try {
        await React.act(async () => { await loadPluginUiHostSupport(); });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(frames.length, JSON.stringify(screen.tree.toJSON())).toBeGreaterThan(0);
        }, { timeout: 10_000 });
        const guest = readGuestFrame(frames.at(-1)!);
        let result: unknown;
        await React.act(async () => {
            await guest.send('ready', { ready: true });
            await guest.send('hostApi', { wireVersion: 1, kind: 'negotiate', identity: guest.identity, apiRange: '^1.0.0' });
            result = await guest.send('hostApi', { wireVersion: 1, kind: 'request', identity: guest.identity, requestId: 'list',
                method: 'executeAction', payload: { action: 'session.list', input: { limit: 1 } } });
        });
        expect(result).toMatchObject({ kind: 'result', payload: foreign ? { kind: 'error', error: { code: 'action_disabled' } }
            : { kind: 'result', result: { sessions: [{ id: listedSession.id }] } } });
        expect(listReads).toBe(foreign ? 0 : 1);
    } finally { await screen.unmount(); await connection.dispose(); disposeActionLoader(); vi.unstubAllGlobals(); }
});


it.each([
    { host: 'Project', flow: 'edit', writer: 'other' },
    { host: 'Work Board', flow: 'edit', writer: 'other' },
    { host: 'Session Board', flow: 'edit', writer: 'other' },
    { host: 'Session Board', flow: 'edit', writer: 'viewer' },
    { host: 'Session Board', flow: 'copy', writer: 'other' },
    { host: 'Session Board', flow: 'copy', writer: 'shared session' },
    { host: 'Session Board', flow: 'copy', writer: 'viewer' },
    { host: 'Session Board', flow: 'public copy', writer: 'viewer' },
    { host: 'saved group', flow: 'add', writer: 'viewer' },
] as const)('shows the $host $flow preview for $writer', async ({ host, flow, writer }) => {
    const listedSession = createPlainSessionCurrentProjectionRecordFixture({ id: 'listed-session' });
    let listReads = 0;
    const http = createHomeHubArtifactHttpBoundary('viewer', undefined, { sessionList: query => {
        if (query.get('limit') !== '1') return [];
        listReads += 1;
        return [listedSession];
    } });
    const features = createRootLayoutFeaturesResponse();
    if (flow === 'public copy' && !tryWriteServerEnabledBitInPlace(features, 'account.publicProfiles', true)) {
        throw new Error('Expected the Public profile feature');
    }
    const publicText = 'Public widget preview';
    const definition = WidgetDefinitionV1Schema.parse({
        v: 1, id: 'html-reader', name: 'Session reader', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'label', title: 'Label', widget: 'text' }] },
        inputSchema: { type: 'object', properties: { label: { type: 'string' } }, additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Sessions</main>'),
            requestedCapabilities: { network: 'open', hostMethods: ['context', 'executeAction'], actions: ['session.list'] } },
        ...(flow === 'public copy' ? { publicPresentation: {
            kind: 'declarative', document: { version: 1, root: { kind: 'text', text: publicText } },
        } } : {}),
    });
    const instance = { v: 1, id: 'reader', definition: { kind: 'inline', definition },
        bindings: { label: { kind: 'value', value: 'Sessions' } }, networkOverride: { network: 'none' } } satisfies WidgetInstanceV1;
    let project: ReturnType<typeof createLayoutArtifactHttpBoundary<ReturnType<typeof WidgetAreaLayoutV1Schema.parse>>> | undefined;
    const fixtureId = `preview-${host}-${flow}-${writer}`.toLowerCase().replaceAll(' ', '-');
    const connection = await restoreServerAccountForTest({
        serverUrl: `https://${fixtureId}.test`, serverIdentityId: `srv_${fixtureId}`,
        accountId: 'viewer', request: (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Promise.resolve(Response.json(features));
            if (project && path.startsWith('/v1/artifacts')) return project.request(url, init);
            if (flow === 'public copy' && path === '/v1/account/public-profile') {
                const snapshot = PublicProfileSnapshotV1Schema.parse({ v: 1, computedAtMs: 10,
                    coverage: { status: 'partial', method: 'runtime' }, fieldCoverage: {},
                    period: { startMs: 1, endMs: 9, timeZoneOffsetMinutes: 0 }, facts: {} });
                return Promise.resolve(Response.json(PublicProfileOwnerReadV1Schema.parse({
                    kind: 'ready', context: { handle: 'viewer', identity: {}, service: null, urls: null },
                    record: { state: 'published', policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {}, projectSelections: [],
                        query: { period: { relative: '90days' } }, snapshot, layout: { v: 1, items: [] },
                        appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, updatedAtMs: 1, publishedAtMs: 1, restriction: null },
                })));
            }
            return http.request(url, init);
        },
    });
    const viewer = getActiveServerAccountScope()!;
    const disposeActionLoader = await installRealActionExecutorModuleLoader();
    const runtime = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId: viewer.serverId, platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' as const },
        reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
    const descriptor = describeAuthoredWidgetDefinitionV1(definition, instance.definition);
    const projectScope: WidgetSurfaceRefV1 = { ...viewer, owner: { kind: 'project', projectId: 'dashboard' } };
    const isForeign = writer !== 'viewer';

    function Dashboard() {
        const { port, context } = useProjectWidgetAreaBinding({
            serverId: viewer.serverId, projectName: 'Dashboard',
            activeCheckout: { id: 'checkout', serverId: viewer.serverId, machineId: 'machine', rootPath: '/repo',
                projectKey: 'dashboard', createdAtMs: 1 },
        });
        return <WidgetArea port={port} context={context} geometry="column" title="Dashboard" surfaceName="Dashboard"
            dashboard={{ addLabel: 'Add widget' }} testID="dashboard" />;
    }

    let content: React.ReactElement;
    if (host === 'Project') {
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface: projectScope, items: [{ kind: 'widget', instance, size: 'medium' }] });
        project = createLayoutArtifactHttpBoundary('viewer', { artifactId: buildWidgetSurfaceArtifactIdV1(projectScope),
            kind: 'widget-area-layout.v1', defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        project.seed(layout);
        project.setGrants([{ principal: { kind: 'team', teamId: 'studio' }, accessLevel: 'edit', createdByAccountId: 'viewer',
            createdAt: 1, display: { name: 'Studio' } }]);
        content = <Dashboard />;
    } else if (host === 'Work Board') {
        const scope: WidgetSurfaceRefV1 = { serverId: viewer.serverId, accountId: 'board-owner', owner: { kind: 'workBoard', boardId: 'board' } };
        const placement = { kind: 'widget', ref: { surface: scope, instanceId: instance.id }, instance, size: 'medium' } as const;
        const board = WorkBoardV1Schema.parse({ ...createWorkBoardV1({ id: 'board', name: 'Work Board' }), widgets: [placement] });
        const persistence = createWorkBoardArtifactBoundary({ v: 1, boards: [board] });
        persistence.rows.set('board', { ...persistence.rows.get('board')!, shared: true, othersCanWrite: true });
        const store = createWorkBoardAccountStore(persistence.transport, () => runtime.accountLifetime?.isCurrent() === true);
        const releaseBoard = store.retainView(() => () => {}, 'board:board');
        await store.refresh();
        const othersCanWrite = store.isBoardWritableByOthers('board');
        releaseBoard();
        expect(othersCanWrite).toBe(true);
        content = <BoardWidgetCard boardId="board" placement={placement} scope={scope} admittedViewer={viewer}
            descriptor={descriptor} othersCanWrite={othersCanWrite} audience="shared" dispatch={store.queue.dispatch}
            size="medium" index={0} count={1} active testID="reader" />;
    } else if (host === 'Session Board') {
        const session = createSessionFixture({ id: 'board', serverId: viewer.serverId,
            access: createSessionAccessFixture(writer === 'shared session' ? 'edit' : 'owner') });
        storage.getState().applySessions([session]);
        const item = SessionSurfaceItemV1Schema.parse({ v: 1, title: 'Session reader', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
            ...(writer === 'other' ? { fromAnotherPerson: true } : {}), source: { kind: 'widget', instance } });
        content = <SessionWidgetHost sessionId={session.id} serverId={viewer.serverId} session={session} host="details" density="full" canEdit
            item={{ itemId: instance.id, revision: 'revision-1', state: { kind: 'ready', item } }}
            resolveSourceAvailability={createSessionBoardSourceAvailabilityResolver({ hostedHtmlRendererAvailable: true })}
            onSetInputs={async () => ({ ok: true })} testID="reader" />;
    } else {
        const { id: _placementId, ...child } = instance;
        const fragment = WidgetLayoutFragmentSummaryV1Schema.parse({ artifactId: 'group', name: 'Session widgets', childCount: 1,
            inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
            group: { width: 'full', children: [{ kind: 'widget', instance: child, size: 'medium' }] } });
        content = <WidgetGroupFragmentPreview fragment={fragment} candidates={[descriptor]} draft={{ bindings: {} }}
            scope={{ ...viewer, owner: { kind: 'home' } }} providedContext={{}} phone={false} testID="group-preview" />;
    }

    vi.stubGlobal('location', { origin: 'https://app.happier.dev' });
    await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
    const screen = await renderScreen(<InjectedAuthProvider credentials={connection.credentials}>
        <AppShellPluginUiProjectionValueProvider value={runtime}>{content}</AppShellPluginUiProjectionValueProvider>
    </InjectedAuthProvider>);
    try {
        await act(async () => { await loadPluginUiHostSupport(); });
        if (host === 'Work Board') {
            await vi.waitFor(() => expect(screen.findAllByTestId('html-copy-frame').some(node => Boolean(node.props.engine)), screen.getTextContent()).toBe(true));
        }
        if (host !== 'saved group') {
            const trigger = host === 'Project' ? 'dashboard.widget.reader.menuTrigger' : host === 'Work Board' ? 'reader.menu' : 'reader-actions';
            const entry = flow !== 'edit' ? 'addTo' : host === 'Session Board' ? 'edit-inputs' : 'editInputs';
            const menuEntry = () => screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === trigger)
                ?.props.actions.find((action: { id: string }) => action.id === entry);
            await vi.waitFor(() => expect(menuEntry()?.onPress, screen.getTextContent()).toBeTypeOf('function'));
            await act(async () => { menuEntry()!.onPress(); });
            if (flow !== 'edit') await screen.pressByTestIdAsync(`reader.addTo.destination.${flow === 'public copy' ? 'public-profile' : 'home'}`);
        }
        const preview = () => screen.findAllByType(WidgetSetupPreview).at(-1);
        await vi.waitFor(() => expect(preview(), screen.getTextContent()).toBeDefined());
        if (flow === 'public copy') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(publicText));
            expect(preview()!.findAllByType(SurfaceStateCard).some(node => node.props.kind === 'unavailable')).toBe(false);
            return;
        }
        const previewFrame = () => preview()?.findAll(node => node.props.testID === 'html-copy-frame' && Boolean(node.props.engine))[0]
            ?.props.engine as Record<string, unknown> | undefined;
        await vi.waitFor(async () => {
            await flushHookEffects();
            const diagnostics = preview()?.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode).join(', ');
            expect(previewFrame(), diagnostics || screen.getTextContent()).toBeDefined();
        }, { timeout: 10_000 });
        const frame = previewFrame()!;
        expect.soft(String(frame.html).match(/connect-src ([^;]+);/)?.[1]).toBe('data:');
        if (host === 'saved group') return;

        const guest = readGuestFrame(frame);
        let result: unknown;
        await act(async () => {
            await guest.send('ready', { ready: true });
            await guest.send('hostApi', { wireVersion: 1, kind: 'negotiate', identity: guest.identity, apiRange: '^1.0.0' });
            result = await guest.send('hostApi', { wireVersion: 1, kind: 'request', identity: guest.identity, requestId: 'list',
                method: 'executeAction', payload: { action: 'session.list', input: { limit: 1 } } });
        });
        expect.soft(result).toMatchObject({ kind: 'result', payload: isForeign ? { kind: 'error', error: { code: 'action_disabled' } }
            : { kind: 'result', result: { sessions: [{ id: listedSession.id }] } } });
        expect(listReads).toBe(isForeign ? 0 : 1);
    } finally { await screen.unmount(); await connection.dispose(); disposeActionLoader(); vi.unstubAllGlobals(); }
});
