// @vitest-environment jsdom
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import * as React from 'react';
import { act } from 'react';
import type { ScaledSize, View as NativeViewInstance, ViewProps } from 'react-native';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizePluginUiDestinationBindingV1, PluginUiReadComposerResultV1Schema, type PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createLayoutChangeEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ensureBundledPluginUiDeclarationsLoaded, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import '@/sync/domains/state/storageStore';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import type { DetailsTabState } from '../workspace/detailsWorkspaceTypes';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel, type PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { projectPluginUiProjectionAvailability } from '@/sync/domains/plugins/ui/projectionUnion';
import type { BoundPluginSurfaceBinding } from '@/components/plugins/surfaces/boundPluginSurfaceController';
import { SessionDetailsPanel } from '@/components/sessions/panes/SessionDetailsPanelHost.web';
import { SessionCockpitTabNavigator } from '@/components/workspaceCockpit/session/SessionCockpitTabNavigator';
import { SessionCockpitChromeRegistryProvider } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { AppPaneModalProvider } from '@/components/appShell/providers/AppPaneModalProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { AppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { SessionViewerDestinationScope } from '@/components/sessions/viewer/SessionViewerDestinationScope';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { FilePagePluginViewerHeader } from '@/components/workspaces/files/file/FilePagePluginViewerHeader';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { CurrentUiContextProvider } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { createPluginDetailsDestinationTab, PluginDetailsDestinationLaunchScope, usePluginDetailsDestinationLaunchStaging } from './pluginDetailsDestination';

const viewport = vi.hoisted(() => ({ width: 800, measure: false, listeners: new Set<(event: { window: ScaledSize; screen: ScaledSize }) => void>() }));
installSessionDetailsPanelNonRnModuleMocks();
vi.mock('@react-navigation/native', async () => await vi.importActual('@react-navigation/native'));
// The native-screens SDK is the platform boundary. Keep the actual tab router,
// scene descriptors and the product's tab-bar transition bridge beneath it.
vi.mock('@react-navigation/bottom-tabs', async () => ({
    BottomTabView: (props: import('@react-navigation/bottom-tabs').BottomTabBarProps & Readonly<{
        tabBar?: (props: import('@react-navigation/bottom-tabs').BottomTabBarProps) => React.ReactNode;
    }>) => {
        const focusedKey = props.state.routes[props.state.index]!.key;
        const [visited, setVisited] = React.useState<readonly string[]>([focusedKey]);
        if (!visited.includes(focusedKey)) setVisited([...visited, focusedKey]);
        return React.createElement(React.Fragment, null, props.tabBar?.(props),
            props.state.routes.filter(route => visited.includes(route.key) || route.key === focusedKey)
                .map(route => React.createElement('div', { key: route.key, hidden: route.key !== focusedKey },
                    props.descriptors[route.key]!.render())));
    },
}));
vi.mock('react-native', async () => {
    const React = await import('react');
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    const NativeView = native.View as unknown as React.ComponentType<ViewProps & { ref?: React.Ref<NativeViewInstance> }>;
    const View = React.forwardRef<NativeViewInstance, ViewProps>((props, ref) => {
        React.useLayoutEffect(() => {
            if (!viewport.measure || typeof props.onLayout !== 'function') return;
            props.onLayout(createLayoutChangeEvent({ x: 0, y: 0, width: viewport.width, height: 24 }));
        }, [props.onLayout, viewport.width]);
        return React.createElement(NativeView, { ...props, ref });
    });
    const subscribe = (listener: () => void) => {
        viewport.listeners.add(listener);
        return () => { viewport.listeners.delete(listener); };
    };
    return { ...native, View, useWindowDimensions: () => {
        const width = React.useSyncExternalStore(subscribe, () => viewport.width, () => viewport.width);
        return { width, height: 900, scale: 1, fontScale: 1 };
    }, Dimensions: {
        get: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
        addEventListener: (_event: string, listener: () => void) => {
            viewport.listeners.add(listener);
            return { remove: () => { viewport.listeners.delete(listener); } };
        },
    } };
});
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, Text, ScrollView } = await import('react-native');
    const mock = createReanimatedModuleMock();
    return { ...mock, default: { ...mock.default, View, Text, ScrollView }, View, Text, ScrollView };
});
// Load the real destination graph before the mounted deadline, as the active App does.
await import('@/components/sessions/panes/SessionDetailsPanel');

let wireProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 0, familiesById: {} });
const recording = '{"version":2,"width":80,"height":24}\n[0,"o","Session recording"]\n';
const recordingBytes = new TextEncoder().encode(recording);
let fileBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>;
beforeEach(async () => {
    // The packaged asset boundary supplies an Account projection alongside the
    // socket Machine projection, as the real app does before either pane mounts.
    const pluginId = 'happier.resize-fixture';
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0',
        displayName: 'Resize fixture', runtime: { apiVersion: 1 }, contributes: { ui: {
            renderers: [{ id: 'card', kind: 'reactNative', artifact: 'card', requiredHostMethods: [] }],
        } } });
    const digest = `sha256:${'a'.repeat(64)}`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'card', tier: 'reactNative', digest,
        entry: 'react-native/card/entry.cjs.bundle', files: [{ relativePath: 'react-native/card/entry.cjs.bundle', digest, byteSize: 1 }],
        executable: { exports: ['renderSurface'] }, builtWith: { bundler: 'esbuild', version: '0.27.2' }, hostUiApiRange: '^1.0.0' });
    installBundledPluginUiDeclarationsForTest([{ pluginId, pluginVersion: manifest.version,
        packageName: '@happier-dev/plugins-resize-fixture', displayName: resolvePluginLocalizedStringV2Text(manifest.displayName),
        normalizedManifest: manifest, artifactGraphs: [graph], entriesById: projectPluginPortableUiDeclarationsV1(manifest, [graph]) }]);
    fileBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-pane.test',
        serverIdentityId: 'srv_session_pane', accountId: 'account-a', machineId: 'machine-1', tokenEpoch: 0,
        actionId: 'daemon.filesystem.readFile',
        execute: () => ({ success: true, content: Buffer.from(recordingBytes).toString('base64') }) });
});
const runtime = installSessionPaneRuntimeTestHarness({ sessionId: 'session-1',
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    request: (url, init) => fileBoundary.handle(new URL(String(url)), init),
    scopeId: ({ sessionId, serverId }) => createSessionPaneScopeId(sessionId, serverId),
    // The cockpit runtime consumes the real daemon projection/currentness path.
    rpc: async method => method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: wireProjection })
        : method === RPC_METHODS.STAT_FILE
        ? { success: true, exists: true, kind: 'file', modifiedMs: 1,
            sizeBytes: recordingBytes.byteLength, contentHash: bytesToHex(sha256(recordingBytes)) }
        : { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Method not found' },
    features: () => createRootLayoutFeaturesResponse({ features: {
        browser: { enabled: true, internal: { enabled: true }, viewTargets: { enabled: true } },
        plugins: { enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } } },
    } }),
});
beforeEach(async () => {
    wireProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 0, familiesById: {} });
    viewport.width = 800;
    viewport.measure = false;
    const machine = createHydratedPlainMachineFixture({ id: 'machine-1', accountId: runtime.accountScope!.accountId,
        machine: { activeAt: Date.now() } });
    await publishMachineInventoryForTest(runtime.accountScope!, [machine]);
    await ensureBundledPluginUiDeclarationsLoaded();
    replacePluginAccountAvailabilityProjection({ scope: runtime.accountScope!,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    expect(readPluginAccountAvailability(runtime.accountScope!).readAccountUiProjection()).not.toBeNull();
});

function createDetailsTabProjection() {
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: 'com.example.viewer',
        destinationId: 'workspace-file',
        rendererId: 'workspace-file-renderer',
        container: 'detailsTab',
        target: { kind: 'session', sessionIdPath: '/session/id' },
        instancePolicy: 'multiple',
    });
    if (!binding) throw new Error('details-tab binding fixture must be admitted');
    const placement = {
        id: 'surfacePlacement:com.example.viewer:workspace-file',
        pluginId: 'com.example.viewer',
        occurrenceId: 'com-example-viewer-occurrence',
        contributionKind: 'surfacePlacement' as const,
        descriptorId: 'workspace-file',
        binding,
        target: binding.target,
        renderer: { kind: 'reactNative', contributionId: 'workspace-file-renderer' },
        display: { developerFallback: 'Workspace file viewer' },
        availability: { state: 'available' as const, reason: 'available', diagnostics: [] },
        // `normalizePluginUiProjection` materializes this required field as an
        // empty readonly list when the daemon placement declares no actions.
        headerActions: [],
        hostOrigin: {
            machineId: 'machine-1',
            serverId: runtime.serverId,
            phase: 'current',
            interactionEnabled: true,
            executionOrigin: {
                serverIdentityId: runtime.serverIdentityId,
                materializationRef: {
                    pluginId: 'com.example.viewer',
                    machineId: 'machine-1',
                    materializationId: 'viewer-install-1',
                },
            },
        },
    } satisfies PluginUiSurfacePlacementProjection;
    return {
        placement,
        projection: {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            generation: 4,
            surfacePlacementsById: { [placement.id]: placement },
        } satisfies PluginUiProjectionModel,
    };
}

function createPrivateBinding(): BoundPluginSurfaceBinding {
    return Object.freeze({
        openableContent: Object.freeze({
            ref: Object.freeze({ kind: 'workspaceFile' as const, handle: 'viewer-ref-1' }),
            stat: async () => ({
                status: 'ready' as const,
                mimeType: 'text/plain',
                contentClass: 'text' as const,
                extension: '.txt',
                sizeBytes: 22,
                revision: 'revision-1',
            }),
            read: async () => ({
                status: 'ready' as const,
                content: { kind: 'utf8' as const, text: 'private file data' },
                revision: 'revision-1',
            }),
        }),
    });
}

function createDetailsRenderInput(): DetailsSurfaceRenderInputV1 {
    const tab: DetailsTabState = {
        ...createPluginDetailsDestinationTab({
            destination: { pluginId: 'com.example.viewer', localId: 'workspace-file' },
            instanceKey: 'file-instance-1',
            title: 'Workspace file viewer',
        }),
        isPinned: true,
        isPreview: false,
    };
    return {
        tab,
        descriptor: {
            surfaceId: 'session:session-1:details:plugin-file',
            resourceKey: 'pluginDetailsDestination:plugin-file',
            scope: { kind: 'session', sessionId: 'session-1', serverId: runtime.serverId, machineId: 'machine-1' },
            region: 'details',
            status: 'available',
        },
        scope: { kind: 'session', sessionId: 'session-1', serverId: runtime.serverId, machineId: 'machine-1' },
        region: 'details',
        active: true,
        callbacks: {},
    };
}

describe('Session plugin File responsive presentation', () => {
    it.each([
        { extension: '.cast', contentClass: 'text' },
        { extension: '.xlsx', contentClass: 'binary' },
        { extension: '.pptx', contentClass: 'binary' },
    ] as const)('presents the hosted $extension viewer and preserves its Session methods across layouts', async ({ extension, contentClass }) => {
        const path = `demo-v2${extension}`;
        const office = contentClass === 'binary';
        if (office) {
            const { storage } = await import('@/sync/domains/state/storage');
            const session = storage.getState().sessions['session-1'];
            if (!session) throw new Error('Expected the seeded Session');
            // As a Home sends it: where the Session works stands in its owner's part only.
            const owner = readSessionOwnerMetadataView(session)!;
            storage.getState().applySessions([{ ...session, active: true, activeAt: Date.now(), metadataLayoutVersion: 1,
                metadata: projectSessionSharedMetadataV1({ metadata: owner }) as unknown as typeof session.metadata, ownerMetadataView: owner }]);
        }
        viewport.width = 1280;
        viewport.measure = true;
        const fixture = createDetailsTabProjection();
        const binding = normalizePluginUiDestinationBindingV1({ pluginId: fixture.placement.pluginId,
            destinationId: 'workspace-file', rendererId: 'workspace-file-renderer', container: 'detailsTab',
            target: { kind: 'session', sessionIdPath: '/session/id' }, instancePolicy: 'singleton' });
        if (!binding) throw new Error('Viewer binding must be admitted');
        const placement = { ...fixture.placement, binding, target: binding.target,
            renderer: { kind: 'hostedHtml' as const, contributionId: 'workspace-file-renderer',
                requiredHostMethods: ['statOpenableContent', 'readOpenableContent'],
                source: artifactHtmlBundleFromBodyV1('<p>Session File viewer</p>') } };
        const viewer = { id: 'openableContentViewer:com.example.viewer:file-session', pluginId: placement.pluginId,
            contributionKind: 'openableContentViewer' as const, descriptorId: 'file-session',
            identity: { pluginId: placement.pluginId, localId: 'file-session' },
            viewer: { contentClasses: [contentClass], extensions: [extension], defaultForExtensions: true },
            destination: { pluginId: placement.pluginId, localId: 'workspace-file' },
            occurrenceId: placement.occurrenceId, hostOrigin: placement.hostOrigin };
        const { hostOrigin: placementOrigin, ...wirePlacement } = placement;
        const { hostOrigin: viewerOrigin, ...wireViewer } = viewer;
        wireProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 4,
            installedPackagesById: { [placement.pluginId]: {
                id: placement.pluginId, displayName: 'Session File viewer', version: '1.0.0', enabled: true,
                source: { kind: 'path', locator: '/tmp/session-file-viewer' },
                occurrenceId: placement.occurrenceId,
                sourceCustody: { kind: 'development', registeredRootId: 'session-viewer-test-root' },
                declaresContributionPoints: false, executionOrigin: placementOrigin.executionOrigin,
            } }, familiesById: {
            pluginUi: { family: 'pluginUi', entriesById: {
                [placement.id]: { ...wirePlacement, executionOrigin: placementOrigin.executionOrigin },
                [viewer.id]: { ...wireViewer, executionOrigin: viewerOrigin.executionOrigin },
            } },
        } });
        const container = document.createElement('div'); document.body.appendChild(container);
        const root = createRoot(container);
        let currentPane: ReturnType<typeof useAppPaneScope> | null = null;
        let currentSubscription: React.ContextType<typeof AppPaneContext> = null;
        function PaneProbe() {
            currentPane = useAppPaneScope(createSessionPaneScopeId('session-1', runtime.serverId));
            currentSubscription = React.useContext(AppPaneContext);
            return null;
        }
        const readPane = () => {
            if (!currentPane) throw new Error('Session pane has not mounted');
            return currentPane;
        };
        const update = async (layout: string) => {
            viewport.width = layout === 'phone' ? 390 : 1280;
            await act(async () => {
                const dimensions = { width: viewport.width, height: 900, scale: 1, fontScale: 1 };
                for (const listener of viewport.listeners) listener({ window: dimensions, screen: dimensions });
                root.render(React.createElement(InjectedAuthProvider, { credentials: runtime.credentials, children: React.createElement(AppPaneModalProvider, null, React.createElement(ThemeProvider, { value: DefaultTheme, children: React.createElement(SessionCockpitChromeRegistryProvider, null,
                    React.createElement(SessionViewerDestinationScope, { sessionId: 'session-1', serverId: runtime.serverId },
                    React.createElement(MainAppTabStateProvider, null, React.createElement(CurrentUiContextProvider, null,
                        React.createElement(PaneProbe),
                        React.createElement(SessionCockpitTabNavigator, {
                            sessionId: 'session-1', scopeId: createSessionPaneScopeId('session-1', runtime.serverId), routeServerId: runtime.serverId,
                            initialSurface: 'tabs', terminalTabAvailable: false,
                            experience: layout === 'phone' ? 'cockpit' : 'classic',
                        }))))) })) }));
            });
        };
        try {
            await update('desktop');
            await act(async () => {
                currentSubscription!.getSnapshot().dispatch({ type: 'setMainHidden',
                    scopeId: createSessionPaneScopeId('session-1', runtime.serverId), hidden: true });
                readPane().openRight({ tabId: 'files', present: false });
                readPane().openDetailsTab(createWorkspaceFileDetailsTab(path));
            });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(readPane().scopeState?.details.tabs[0]?.kind, container.textContent ?? '').toBe('pluginDetailsDestination');
                expect(container.querySelector('iframe'), container.textContent ?? '').not.toBeNull();
            }, { timeout: 30_000 });
            for (const layout of ['desktop', 'phone', 'desktop-return']) {
                await update(layout);
                expect(readPane().scopeState?.details.tabs[0]?.kind, container.textContent ?? '').toBe('pluginDetailsDestination');
                expect(container.querySelectorAll('[data-testid="file-details-header.root"]').length, layout).toBeGreaterThan(0);
                expect(container.querySelector('iframe'), layout).not.toBeNull();
                if (office && layout === 'phone') {
                    const { createComposerPresentationHostHandlers } =
                        await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
                    const scope = runtime.accountScope;
                    if (!scope) throw new Error('Expected the addressed Home Account');
                    const ref = { kind: 'session', sessionId: 'session-1' } as const;
                    const handlers = createComposerPresentationHostHandlers({
                        scope,
                        mountedComposer: ref,
                        owner: { identity: { pluginId: placement.pluginId, localId: 'workspace-file' },
                            occurrenceId: placement.occurrenceId, surfaceInstanceKey: 'phone-file' },
                    });
                    const surface = {
                        pluginId: placement.pluginId, contributionId: 'workspace-file',
                        surfaceId: 'phone-file', placement: 'sessionPane', platform: 'web',
                        channel: 'internal', resourceScope: [], diagnostics: [],
                    } satisfies PluginUiHostApiRequestEnvelopeV1['surface'];
                    const read = () => handlers.readComposer!({
                        version: 1, requestId: 'read', surface, method: 'readComposer', payload: { ref },
                    });
                    try {
                        await vi.waitFor(() => expect(read()).toMatchObject({ status: 'ready', snapshot: { ref } }));
                        const reply = PluginUiReadComposerResultV1Schema.parse(read());
                        if (reply.status !== 'ready') throw new Error('Expected the docked composer to be available');
                        const text = `See ${path}`;
                        await act(async () => {
                            await expect(handlers.applyComposer!({
                                version: 1, requestId: 'apply', surface, method: 'applyComposer',
                                payload: { ref, transaction: {
                                    expectedRevision: reply.snapshot.revision,
                                    operations: [{ kind: 'text.set', text }],
                                } },
                            })).resolves.toMatchObject({ status: 'applied' });
                        });
                        expect(read()).toMatchObject({ status: 'ready', snapshot: { text } });
                        const dock = container.querySelector('[data-testid="phone-office-composer"]');
                        expect(dock).not.toBeNull();
                        const chatScene = dock?.querySelector('[data-testid="session-cockpit-scene:chat"]');
                        expect(chatScene).not.toBeNull();
                        expect(chatScene?.closest('[inert]')).toBeNull();
                        // Live under the file from the start, in sight only while the message holds a place of this file.
                        const inSight = (part: Element | null = dock) => {
                            for (let node = part; node && node !== container; node = node.parentElement) {
                                if (getComputedStyle(node).display === 'none') return false;
                            }
                            return container.contains(part);
                        };
                        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
                        const attachment = (key: string, placePath: string, pointed: boolean) => ({
                            v: 1, instanceId: key, attachment: { pluginId: placement.pluginId, localId: 'place' }, key, value: {},
                            presentation: { label: key, typeLabel: 'Place', openFile: { kind: 'workspace_file', workspaceId: 'workspace-1',
                                machineId: 'machine-1', path: placePath, ...(pointed ? { filePosition: { pluginId: placement.pluginId, position: { at: 1 } } } : {}) } },
                        });
                        const hold = async (...attachments: ReturnType<typeof attachment>[]) => {
                            await act(async () => { writeExistingSessionDraft({ scope, sessionId: 'session-1', patch: { attachments }, materializationIntent: 'userEdit' }); });
                        };
                        const other = attachment('elsewhere', `other${extension}`, true);
                        const whole = attachment('whole-file', path, false);
                        expect(inSight(), 'a draft without a place').toBe(false);
                        await hold(other, whole);
                        expect(inSight(), 'places of another file').toBe(false);
                        await hold(other, whole, attachment('here', path, true));
                        expect(inSight(), 'a place of this file').toBe(true);
                        await hold(other, whole);
                        expect(inSight(), 'the place taken out').toBe(false);
                        // A question of the Session stands under the file by itself; the message field comes with a place of this file.
                        const field = dock!.querySelector('[data-testid="agent-input-attachment-drop-target"]');
                        expect(field).not.toBeNull();
                        const question = () => dock!.querySelector('[data-testid="agentInput.permissionRequests.fixed"]');
                        const { storage } = await import('@/sync/domains/state/storage');
                        const ask = async (requests: Record<string, { tool: string; kind: 'permission'; arguments: object; createdAt: number }>) => {
                            await act(async () => {
                                storage.getState().applySessions([{ ...storage.getState().sessions['session-1']!,
                                    pendingPermissionRequestCount: Object.keys(requests).length, pendingUserActionRequestCount: 0,
                                    pendingRequestObservedAt: Date.now(), agentState: { requests, completedRequests: null } }]);
                            });
                        };
                        await ask({ ask: { tool: 'Bash', kind: 'permission', arguments: { command: 'ls' }, createdAt: Date.now() } });
                        await vi.waitFor(() => expect(inSight(question()), 'the question').toBe(true));
                        expect(inSight(field), 'the field beside a question alone').toBe(false);
                        await hold(other, whole, attachment('here', path, true));
                        expect(inSight(question()), 'the question beside a place').toBe(true);
                        expect(inSight(field), 'the field for the place').toBe(true);
                        await hold(other, whole);
                        expect(inSight(field), 'the field once the place is out').toBe(false);
                        await ask({});
                        await vi.waitFor(() => expect(inSight(), 'the question answered').toBe(false));
                        // A change of an Office file is asked at that file only.
                        const askAbout = async (asked: string | null, version: number) => {
                            const request = TargetActionApprovalRequestV1Schema.parse({
                                v: 1, kind: 'plugin_target_action', status: asked ? 'open' : 'canceled', createdAtMs: 5, updatedAtMs: 5,
                                createdBy: { surface: 'session_agent', sessionId: 'session-1' }, requestedSurface: 'agent',
                                qualifiedActionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit), summary: 'Change the file',
                                input: { address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace-1', machineId: 'machine-1', path: asked ?? path },
                                    sha256: 'c'.repeat(64), label: 'The place', place: { format: 'docx', paragraph: 1, text: 'Words' } }, operations: [] },
                                sourceCustody: { kind: 'development', registeredRootId: 'office' },
                                policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
                            });
                            await act(async () => {
                                storage.getState().applyArtifacts([{ id: 'change-file', title: 'Change the file', draft: false,
                                    header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request), sessions: ['session-1'],
                                    sourceServerId: runtime.serverId, headerVersion: version, bodyVersion: version, seq: version, createdAt: 5, updatedAt: 5 + version,
                                    isDecrypted: true } as DecryptedArtifact]);
                            });
                        };
                        await askAbout(path, 1);
                        await vi.waitFor(() => expect(inSight(question()), 'a question about this file').toBe(true));
                        await askAbout(`other${extension}`, 2);
                        await vi.waitFor(() => expect(inSight(), 'a question about another file').toBe(false));
                        await askAbout(null, 3);
                        expect(dock!.querySelector('[data-testid="agent-input-attachment-drop-target"]')).toBe(field);
                        expect(container.querySelector('[data-testid="session-cockpit-scene:chat"]')).toBe(chatScene);
                        expect(read()).toMatchObject({ status: 'ready', snapshot: { text, attachments: [{ key: 'elsewhere' }, { key: 'whole-file' }] } });
                    } finally {
                        handlers.dispose();
                    }
                }
                if (office) continue;
                const tabKey = readPane().scopeState!.details.tabs[0]!.key;
                const retained = readPane().scopeState!.details.tabState[tabKey] as
                    { fileViewerLaunch?: { binding?: BoundPluginSurfaceBinding } } | undefined;
                const content = retained?.fileViewerLaunch?.binding?.openableContent;
                expect(content, layout).toBeDefined();
                if (!content) throw new Error('File viewer host binding was lost');
                const stat = await content.stat();
                expect(stat, layout).toMatchObject({ status: 'ready' });
                if (stat.status !== 'ready') throw new Error('File viewer stat is unavailable');
                expect(await content.read({ ref: content.ref, expectedRevision: stat.revision,
                    maxBytes: recordingBytes.byteLength }), layout).toMatchObject({
                    status: 'ready', content: { kind: 'utf8', text: recording },
                });
            }
            await act(async () => readPane().openDetailsTab(createWorkspaceFileDetailsTab(path)));
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(readPane().scopeState?.details.tabs[0]?.kind, container.textContent ?? '').toBe('pluginDetailsDestination');
                expect(container.querySelectorAll('[data-testid="file-details-header.root"]').length).toBeGreaterThan(0);
                expect(container.querySelector('iframe')).not.toBeNull();
            }, { timeout: 30_000 });
        } finally {
            await act(async () => root.unmount()); container.remove();
        }
    });

    it.each(['current', 'establishing'] as const)('keeps the shared File launch while the phone Machine origin is %s', async initialPhonePhase => {
        viewport.width = 1280;
        viewport.measure = true;
        const { placement, projection } = createDetailsTabProjection();
        const details = createDetailsRenderInput();
        const binding = createPrivateBinding();
        // Captured c17 topology: the Account catalog is current while this
        // retained Machine declaration is still establishing its own reader.
        const pendingProjection: PluginUiProjectionModel = { ...projection, surfacePlacementsById: {
            [placement.id]: { ...placement, hostOrigin: { ...placement.hostOrigin,
                phase: 'establishing', interactionEnabled: false } },
        } };
        const pendingAvailability = projectPluginUiProjectionAvailability({ phase: 'establishing', interactionEnabled: false },
            readPluginAccountAvailability(runtime.accountScope!).readAccountUiProjection());
        expect(pendingAvailability).toMatchObject({ phase: 'current', interactionEnabled: true });
        let phoneReady = initialPhonePhase === 'current';
        let stage: ReturnType<typeof usePluginDetailsDestinationLaunchStaging> | undefined;
        function Launcher() { stage = usePluginDetailsDestinationLaunchStaging(); return null; }
        const panel = (phone: boolean) => React.createElement(SurfaceStateSizeProvider, { size: viewport.width < 600 ? 'phone' : 'pane', children: React.createElement(SessionDetailsPanel, { sessionId: 'session-1', scopeId: createSessionPaneScopeId('session-1', runtime.serverId),
                    routeServerId: runtime.serverId, presentation: phone ? 'screen' : 'pane',
                    paneSurfaceScope: { targetKind: 'session', sessionId: 'session-1', serverId: runtime.serverId,
                        machineId: 'machine-1', pluginUiProjection: phone && !phoneReady ? pendingProjection : projection, projectionPhase: 'current',
                        interactionEnabled: true, platform: 'web', accountLifetime: captureActiveServerAccountScopeLifetime() } }) });
        const view = (layout: string | null) => React.createElement(MainAppTabStateProvider, null, React.createElement(CurrentUiContextProvider, null, React.createElement(PluginDetailsDestinationLaunchScope, null,
            React.createElement(Launcher), layout === null ? null : React.createElement(React.Fragment, null,
                React.createElement(RetainedPanelSurface, { isActive: layout === 'desktop-1280', suspendWhenHidden: true, children: panel(false) }),
                layout !== 'desktop-1280' ? React.createElement(RetainedPanelSurface, { isActive: layout === 'phone-390', suspendWhenHidden: true, children: panel(true) }) : null))));
        const container = document.createElement('div');
        document.body.appendChild(container);
        const errors: unknown[] = [];
        const root = createRoot(container, { onCaughtError: error => errors.push(error), onUncaughtError: error => errors.push(error) });
        const update = async (layout: string | null) => {
            // Let Suspense's retained trees commit naturally; act flushes the
            // never-resolving react-freeze thenable instead of browser work.
            flushSync(() => root.render(React.createElement(runtime.Wrapper, null, view(layout))));
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        await update(null);
        try {
            await act(async () => {
                const source = createWorkspaceFileDetailsTab('demo-v2.cast');
                runtime.pane.openDetailsTab(source);
                runtime.pane.replaceDetailsTab(source.key, details.tab, { restoreSourceOnRehydrate: true });
                if (!stage) throw new Error('The active File launch scope did not mount');
                stage({ placement, targetKind: 'session', instanceKey: 'file-instance-1',
                    input: binding.openableContent?.ref, binding,
                    unavailableFallback: () => runtime.pane.replaceDetailsTab(details.tab.key, createWorkspaceFileDetailsTab('demo-v2.cast')),
                    renderFrame: (_context, render) => render.frame(React.createElement(FilePagePluginViewerHeader, {
                        scope: { serverId: runtime.serverId, machineId: 'machine-1', rootPath: '/workspace' },
                        filePath: 'demo-v2.cast', sizeBytes: 22, sessionId: 'session-1', targetKind: 'session',
                        onEdit: () => {} }), render.viewer()) });
            });
            for (const layout of ['desktop-1280', 'phone-390', 'desktop-return']) {
                flushSync(() => {
                    viewport.width = layout === 'phone-390' ? 390 : 1280;
                    const dimensions = { width: viewport.width, height: 900, scale: 1, fontScale: 1 };
                    for (const listener of viewport.listeners) listener({ window: dimensions, screen: dimensions });
                });
                await update(layout);
                expect(runtime.pane.scopeState?.details.tabs[0]?.kind, layout).toBe('pluginDetailsDestination');
                if (layout === 'phone-390' && !phoneReady) {
                    phoneReady = true;
                    await update(layout);
                }
                await vi.waitFor(() => {
                    expect(errors, layout).toEqual([]);
                    expect(container.textContent, layout).toContain('demo-v2.cast');
                }, { timeout: 30_000 });
                expect(errors, layout).toEqual([]);
                const retained = runtime.pane.scopeState?.details.tabState[details.tab.key] as
                    { fileViewerLaunch?: { binding?: BoundPluginSurfaceBinding } } | undefined;
                const content = retained?.fileViewerLaunch?.binding?.openableContent;
                expect(container.textContent).toContain('demo-v2.cast');
                if (layout !== 'desktop-1280') expect(container.querySelectorAll('[data-testid="file-details-header.root"]')).toHaveLength(2);
                expect(content, layout).toBe(binding.openableContent);
                expect(await content?.stat()).toMatchObject({ status: 'ready' });
                expect(await content?.read({ ref: content.ref, expectedRevision: 'revision-1', maxBytes: 22 })).toMatchObject({ status: 'ready' });
            }
        } finally {
            flushSync(() => root.unmount());
            container.remove();
        }
    });
});
