import * as React from 'react';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import * as canonicalDigest from '@happier-dev/protocol/crypto/canonicalDigest';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { PluginAccountAvailabilityIntentReadResponseV1Schema, PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionInputV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createPluginAccountAvailabilityReaderStore } from './reader';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const packaged = vi.hoisted(() => ({
    declarationRead: null as Promise<void> | null,
    declarationLoads: [] as string[],
    accountExecutableBytes: null as Promise<void> | null,
    accountExecutableReads: 0,
    bytes: new TextEncoder().encode(`
const React = require("react");
const { defineUiSurface, usePluginHostApi, useSurfaceContext, TargetedSurface } = require("@happier-dev/plugin-ui");
const { usePluginUiEphemeralSharedScope } = require("@happier-dev/plugin-ui/hostApi");
function AccountPage() {
    const hostApi = usePluginHostApi();
    const context = useSurfaceContext();
    const detail = context.targetedContributions && context.targetedContributions.points
        .flatMap(point => point.protocols).flatMap(protocol => protocol.contributions)
        .flatMap(contribution => contribution.surfaces)[0];
    const [result, setResult] = React.useState(null);
    const scope = usePluginUiEphemeralSharedScope();
    const [sharedValue, setSharedValue] = React.useState(null);
    React.useEffect(() => {
        if (!scope) return;
        const lease = scope.acquire("account-page", () => ({ value: "Account page", dispose() {} }));
        setSharedValue(lease ? lease.value : null);
        return () => lease?.release();
    }, [scope]);
    return React.createElement("Text", { testID: "host-bundled-account-page" },
        React.createElement("Text", { testID: "account-page-invoke", onPress: async () => {
            try { setResult(await hostApi.executeAction("read", {})); }
            catch (error) { setResult({ code: error.code, message: error.message, diagnostics: error.diagnostics }); }
        } }, "Read Account"),
        React.createElement("Text", { testID: "account-page-nested-invoke", onPress: async () => {
            try { setResult(await hostApi.executeAction("nested", {})); }
            catch (error) { setResult({ code: error.code, diagnostics: error.diagnostics }); }
        } }, "Read selected source"),
        result ? React.createElement("Text", { testID: "account-page-result" }, JSON.stringify(result)) : null,
        detail ? React.createElement(TargetedSurface, { surface: detail, input: { id: "personal" } }) : null,
        sharedValue
        ? React.createElement("Text", { testID: "host-bundled-shared-scope-ready" }, sharedValue)
        : "Account page");
}
module.exports.renderSurface = defineUiSurface(function() {
    const context = useSurfaceContext();
    if (context.target?.kind === "deploymentEnvironment") return React.createElement(EnvironmentPage, { target: context.target });
    return React.createElement(context.mount && context.mount.kind === "embedded" ? AccountDetail : AccountPage);
});
function EnvironmentPage({ target }) {
    const host = usePluginHostApi();
    const { useLivePluginResource } = require("@happier-dev/plugin-ui");
    const reference = { hostRead: "deployments.environments.list", input: {
        serverId: target.serverId, projectSourceId: target.projectSourceId, environmentIds: [target.environmentId]
    } };
    const { resource } = useLivePluginResource(reference);
    const [result, setResult] = React.useState(null);
    return React.createElement("Text", { testID: "test-deployment-plugin-page" },
        JSON.stringify(target),
        React.createElement("Text", { testID: "test-deployment-resource-state" }, resource.subscription),
        React.createElement("Text", { testID: "test-deployment-plugin-action", onPress: async () => {
            try {
                const action = await host.executeAction("read", {});
                const response = await host.readResource(reference);
                const data = JSON.parse(new TextDecoder().decode(response.bytes));
                setResult({ action, environmentIds: data.items.map(item => item.environment.id) });
            }
            catch (error) { setResult({ code: error.code }); }
        } }, "Read"),
        result && React.createElement("Text", { testID: "test-deployment-plugin-result" }, JSON.stringify(result)));
}
function AccountDetail() {
    const hostApi = usePluginHostApi();
    const [result, setResult] = React.useState(null);
    return React.createElement("Text", { testID: "account-detail" }, "Personal Account detail",
        React.createElement("Text", { testID: "account-detail-invoke", onPress: async () => {
            try { setResult(await hostApi.executeAction("nested", {})); }
            catch (error) { setResult({ code: error.code }); }
        } }, "Read source"),
        React.createElement("Text", { testID: "account-detail-local-machine-invoke", onPress: async () => {
            setResult(await hostApi.executeAction("nested-local", {}));
        } }, "Read local source"),
        React.createElement("Text", { testID: "account-detail-host-invoke", onPress: async () => {
            setResult(await hostApi.executeAction("nested-host", {}));
        } }, "Use host Action"),
        React.createElement("Text", { testID: "account-detail-explicit-invoke", onPress: async () => {
            setResult(await hostApi.executeAction("nested-explicit", {}));
        } }, "Use local Action"),
        React.createElement("Text", { testID: "account-detail-local-invoke", onPress: async () => {
            setResult(await hostApi.executeAction("read", {}));
        } }, "Read Account"),
        result ? React.createElement("Text", { testID: "account-detail-result" }, JSON.stringify(result)) : null);
}
module.exports.activate = function(api) { api.actions.register("read", async (_input, context) => ({
    surface: context.surface, caller: context.caller ? context.caller.kind : null
}), { observeRead(_input, invalidate) { invalidate(); return { dispose() {} }; } }); api.actions.register("nested", async (_input, context) => {
    try { return await context.services.actions.execute({ pluginId: "acme.provider-source", localId: "list" }, {}); }
    catch (error) { return { code: error.code }; }
}); api.actions.register("nested-local", async (_input, context) => {
    try { return await context.services.actions.execute("local-machine", {}); }
    catch (error) { return { code: error.code }; }
}); api.actions.register("nested-host", async (_input, context) => {
    try { return await context.services.actions.execute("wait", {}); }
    catch (error) { return { code: error.code }; }
}); api.actions.register("nested-explicit", async (_input, context) => {
    try { return await context.services.actions.execute({ pluginId: "happier.fixture", localId: "wait" }, {}); }
    catch (error) { return { code: error.code }; }
}); };`),
    machineRpc: vi.fn<(request: Pick<
        Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0],
        'method' | 'machineId' | 'serverId' | 'payload'
    >) => unknown>(),
}));

// The app-package inventory and native asset IO are the physical bundle boundary.
// Declaration admission, AppShell composition, Artifact verification and evaluation stay real.
vi.mock('./generatedBundledPluginUiArtifacts', async () => {
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { definePlugin } = await import('@happier-dev/plugin-sdk');
    const { defineContributionProtocol } = await import('@happier-dev/plugin-sdk/contributions');
    const { defineProtocolObject, defineProtocolString } = await import('@happier-dev/plugin-sdk/protocol');
    const sourceProtocol = defineContributionProtocol({ id: 'account-source', version: 1, operations: {}, surfaces: {
        detail: { required: true, presentation: 'content', inputSchema: defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' }) },
    } });
    const authored = definePlugin({ id: 'happier.fixture', version: '1.0.0', displayName: 'Fixture',
        contributionPoints: { sources: sourceProtocol.point() },
        actions: { read: { title: 'Read Account', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe', readOnly: true,
            execution: { target: 'account', invokingUi: true, account: { artifactId: 'account-actions', exportName: 'activate' } }, run: async () => null },
            nested: { title: 'Read source', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'account', invokingUi: true, account: { artifactId: 'account-actions', exportName: 'activate' } }, run: async () => null },
            'nested-local': { title: 'Read local source', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'account', invokingUi: true, account: { artifactId: 'account-actions', exportName: 'activate' } }, run: async () => null },
            'nested-host': { title: 'Use host Action', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'account', invokingUi: true, account: { artifactId: 'account-actions', exportName: 'activate' } }, run: async () => null },
            'nested-explicit': { title: 'Use local Action', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'account', invokingUi: true, account: { artifactId: 'account-actions', exportName: 'activate' } }, run: async () => null },
            'local-machine': { title: 'Local Machine source', scopes: ['global'], surfaces: ['plugin'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'daemon' }, run: async () => null },
            wait: { title: 'Local wait', scopes: ['global'], surfaces: ['plugin'], placementBindings: [], dangerLevel: 'safe',
                execution: { target: 'daemon' }, run: async () => null } },
        ui: { renderers: [{ id: 'account', kind: 'reactNative', artifact: 'account', requiredHostMethods: ['readStoredImage', 'executeAction'] },
            { id: 'account-detail', kind: 'reactNative', artifact: 'account', requiredHostMethods: ['executeAction'] },
            { id: 'environment', kind: 'reactNative', artifact: 'account', requiredHostMethods: ['executeAction', 'readResource', 'watchResource'] }],
            views: [
                { id: 'account-page', container: 'appPage', target: { kind: 'app' }, renderer: 'account', title: 'Account page' },
                { id: 'environment-page', container: 'appPage', target: { kind: 'deploymentEnvironment' }, renderer: 'environment', title: 'Environment details' },
            ] },
        contributesTo: { 'happier.fixture': { sources: { personal: sourceProtocol.contribute({
            operations: {},
            surfaces: { detail: { renderer: 'account-detail' } },
        }) } } },
    });
    const manifest = PluginPortableReleaseManifestV1Schema.parse(authored.manifest);
    const relativePath = 'react-native/account/entry.cjs.bundle';
    const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: packaged.bytes }]);
    const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'account', tier: 'reactNative', entry: relativePath, digest,
        files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(packaged.bytes), byteSize: packaged.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    // A dedicated Account executable must own its cache key independently of
    // renderer bytes, as it does in separately authored plugins such as Triage.
    const accountPath = 'react-native/account-actions/entry.cjs.bundle';
    const accountGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'account-actions', tier: 'reactNative', entry: accountPath,
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: accountPath, bytes: packaged.bytes }]),
        files: [{ relativePath: accountPath, digest: computePluginUiArtifactSha256DigestV1(packaged.bytes), byteSize: packaged.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const uiDeclaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture', packageName: '@happier-dev/plugins-fixture',
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, [artifactGraph, accountGraph]),
        normalizedManifest: manifest, artifactGraphs: [artifactGraph, accountGraph],
        declaredExecution: { daemonActions: true, contributionPoints: true } };
    const pointlessManifest = PluginPortableReleaseManifestV1Schema.parse({ ...manifest, id: 'happier.pointless-fixture',
        contributes: { ...manifest.contributes, pluginContributionPoints: [], targetedPluginContributions: [],
            ui: { ...manifest.contributes.ui, renderers: [...manifest.contributes.ui.renderers,
                { id: 'home-glance', kind: 'declarative', root: { kind: 'text', text: 'Home status' } }],
                views: [{ id: 'machine-page', container: 'rightSidebarTab',
                    target: { kind: 'app' }, renderer: 'account', title: 'Current Machine page' },
                { id: 'home-glance', container: 'widget', target: { kind: 'app' }, renderer: 'home-glance',
                    sizeDeclaration: { sizes: ['small'], defaultSize: 'small' }, title: 'Home status' }] } } });
    const pointlessDeclaration = { ...uiDeclaration, pluginId: pointlessManifest.id, normalizedManifest: pointlessManifest,
        entriesById: projectPluginPortableUiDeclarationsV1(pointlessManifest, [artifactGraph, accountGraph]),
        declaredExecution: { daemonActions: true, contributionPoints: false } };
    const widgetManifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, id: 'happier.cold-widget-fixture', version: manifest.version,
        displayName: 'Cold widget fixture', runtime: { apiVersion: 1 },
        contributes: { actions: [{ id: 'open-view', title: 'Open saved view', scopes: ['global'], surfaces: ['ui'],
            placementBindings: [], dangerLevel: 'safe', personOnly: true,
            execution: { target: 'client', platforms: ['web'], client: { artifactId: 'account-actions', exportName: 'activate' } },
        }], ui: {
            renderers: [{ id: 'chart', kind: 'declarative',
                documentSource: { kind: 'resource', resourceId: 'chart-document' },
                root: { kind: 'stack', children: [
                    { kind: 'text', text: 'Admitted widget model' },
                    { kind: 'action', action: 'open-view', label: 'Open saved view' },
                ] },
            }],
            views: [{ id: 'chart', container: 'widget', target: { kind: 'app' }, renderer: 'chart',
                sizeDeclaration: { sizes: ['small'], defaultSize: 'small' }, title: 'Chart' }],
        } },
    });
    const widgetDeclaration = {
        pluginId: widgetManifest.id, pluginVersion: widgetManifest.version, displayName: 'Cold widget fixture',
        packageName: '@happier-dev/plugins-cold-widget-fixture',
        entriesById: projectPluginPortableUiDeclarationsV1(widgetManifest, [accountGraph]),
        normalizedManifest: widgetManifest, artifactGraphs: [accountGraph],
        declaredExecution: { daemonActions: false, contributionPoints: false },
    };
    const { projectBundledPluginUiFirstPaintDeclaration } = await import(
        '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs'
    );
    const widgetDiscovery = await projectBundledPluginUiFirstPaintDeclaration(widgetDeclaration);
    return { BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [...[uiDeclaration, pointlessDeclaration].map(declaration => ({
        ...declaration, normalizedManifest: undefined, presentationManifest: declaration.normalizedManifest,
        loadDeclaration: async () => {
            packaged.declarationLoads.push(declaration.pluginId);
            await packaged.declarationRead;
            return declaration;
        },
    })), {
        ...widgetDiscovery,
        loadDeclaration: async () => {
            packaged.declarationLoads.push(widgetDeclaration.pluginId);
            await packaged.declarationRead;
            return widgetDeclaration;
        },
    }],
        BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [artifactGraph, accountGraph].map((graph, index) => ({
        pluginId: manifest.id, releaseVersion: manifest.version, artifactId: graph.artifactId, tier: graph.tier,
        digest: graph.digest, artifactGraph: graph, files: [{ relativePath: graph.entry, asset: index + 1 }],
    })).concat([artifactGraph, accountGraph].map((graph, index) => ({
        pluginId: pointlessManifest.id, releaseVersion: pointlessManifest.version, artifactId: graph.artifactId, tier: graph.tier,
        digest: graph.digest, artifactGraph: graph, files: [{ relativePath: graph.entry, asset: index + 1 }],
    }))), BUNDLED_PLUGIN_BRAND_MARKS: [] };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///test-app/${asset}/entry.cjs.bundle`, downloadAsync: async () => undefined,
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    constructor(private readonly uri: string) {}
    exists = true;
    bytes = async () => {
        if (this.uri === 'file:///test-app/2/entry.cjs.bundle') {
            packaged.accountExecutableReads++;
            await packaged.accountExecutableBytes;
        }
        return packaged.bytes;
    };
} }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createPluginArtifactTransferBoundary, isPluginArtifactTransferRpc } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
    const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
    const readArtifact: Parameters<typeof createPluginArtifactTransferBoundary>[0] = input => packaged.machineRpc(input);
    const boundaries = new Map<string, ReturnType<typeof createPluginArtifactTransferBoundary>>();
    // The daemon seals a finite transfer for the Home and Account whose credential asked for it.
    async function readFiniteArtifact(input: Parameters<ReturnType<typeof createPluginArtifactTransferBoundary>['request']>[0]
        & Readonly<{ serverId?: string | null }>) {
        if (!input.serverId) throw new Error('Expected an addressed Artifact transfer');
        const bound = await resolveServerCredentialAccountScope(input.serverId);
        const homeId = resolvePortableServerIdentityForRoutingId(input.serverId);
        if (bound.kind !== 'bound' || !homeId) throw new Error('Expected a bound Account for the Artifact transfer');
        const { accountId } = bound.scope;
        const key = JSON.stringify([homeId, accountId]);
        const artifacts = boundaries.get(key) ?? createPluginArtifactTransferBoundary(readArtifact, { homeId, accountId });
        boundaries.set(key, artifacts);
        return artifacts.request(input);
    }
    return createServerScopedMachineRpcBoundaryMock(async input => {
        if (isPluginArtifactTransferRpc(input.method)) return readFiniteArtifact(input);
        const result = packaged.machineRpc(input);
        if (result === undefined) throw new Error('No daemon is reachable');
        // This replaces the transport. Decode raw daemon replies with the caller's ingress parser.
        return input.decodeResult ? input.decodeResult(result) : result;
    });
});

const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { AppShellPluginUiProjectionProvider, useAppShellPluginUiProjection } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { PluginSurfaceHost, PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
const { PluginAppPageScreen } = await import('@/components/appShell/plugins/PluginAppPageScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection,
    readPluginAccountAvailability } = await import('./projection');
const { BUNDLED_PLUGIN_UI_APP_ARTIFACTS, BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { PluginMachineMaterializationV1Schema } = await import('@happier-dev/protocol/plugins/availability');
const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
const { mergeInstalledPluginUiProjections, unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { createInstalledPluginUiReactNativeRuntimeProjectionSource, createPluginUiReactNativeRuntimeProjectionReconciler } = await import('@/components/plugins/reactNative/projectionInvalidation');
const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
const { createPluginReactNativeModuleRegistry } = await import('@/components/plugins/reactNative/moduleRegistry');
const { resolveProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableProjection');
const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
const enabledPluginFeatures = createRootLayoutFeaturesResponse({ features: { plugins: {
    enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
} } });

beforeAll(async () => {
    // Each bundle's Metro requires share the real, platform-adapted Vitest modules.
    const require = createRequire(import.meta.url);
    const ui = await loadVitestModuleForNodeRequire(pathToFileURL(require.resolve('@happier-dev/plugin-ui')),
        () => import('@happier-dev/plugin-ui'));
    try {
        const hostApi = await loadVitestModuleForNodeRequire(pathToFileURL(require.resolve('@happier-dev/plugin-ui/hostApi')),
            () => import('@happier-dev/plugin-ui/hostApi'));
        return () => { hostApi.dispose(); ui.dispose(); };
    } catch (error) {
        ui.dispose();
        throw error;
    }
});

async function serveInstalledEnvironmentPlugin(pluginId: string, serverId: string, machineId: string) {
    const { manifest: deployManifest } = await import('@happier-dev/plugins-deploy-vercel/manifest');
    const { PluginProjectionV2Schema, DaemonPluginUiArtifactBytesReadRequestSchema, DaemonPluginUiArtifactBytesReadResponseSchema } =
        await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } =
        await import('@happier-dev/protocol/plugins/ui');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { encodeBase64 } = await import('@/encryption/base64');
    const installId = 'environment-plugin-install';
    const sourceCustody = { kind: 'development' as const, registeredRootId: 'environment-plugin-source' };
    const origin = { serverIdentityId: serverId, sourceRef: { machineId, pluginId, sourceCustody } };
    const bundle = new TextEncoder().encode(new TextDecoder().decode(packaged.bytes)
        .replace('test-deployment-plugin-page', 'installed-deployment-plugin-page'));
    const relativePath = 'react-native/deploy-details/entry.cjs.bundle';
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
        artifactId: 'deploy-details', tier: 'reactNative', entry: relativePath,
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: bundle }]),
        files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bundle), byteSize: bundle.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0',
    });
    // Keep the deploy-target role schemas from the public authoring manifest. Supply the installed
    // author's own package identity, view and renderer instead of constructing a host placement.
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ ...deployManifest, id: pluginId,
        contributes: { ...deployManifest.contributes, ui: {
            views: [{ id: 'environment-page', title: 'Installed deployment details', container: 'appPage',
                target: { kind: 'deploymentEnvironment' }, renderer: 'deploy-details-native' }],
            renderers: [{ id: 'deploy-details-native', kind: 'reactNative', artifact: 'deploy-details',
                requiredHostMethods: ['readResource', 'watchResource'] }],
        } },
    });
    const declaredUiEntries = projectPluginPortableUiDeclarationsV1(manifest, [graph]);
    const materialization = PluginMachineMaterializationV1Schema.parse({
        pluginId, version: manifest.version, machineId, serverIdentityId: serverId, materializationId: installId,
        sourceClass: 'localPath', portableRelease: false, enabled: true, trustState: 'trusted', observedAt: 1,
        uiArtifacts: [], declaredManifest: manifest, declaredUiEntries,
    });
    const wire = PluginProjectionV2Schema.parse({
        v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Installed deployment fixture',
            version: manifest.version, enabled: true, source: { kind: 'localPath', locator: sourceCustody.registeredRootId },
            occurrenceId: installId, executionOrigin: origin, sourceCustody, declaresContributionPoints: false } },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(
            Object.entries(declaredUiEntries).map(([id, entry]) => [id, {
                ...entry, occurrenceId: installId, executionOrigin: origin,
                ...(entry.contributionKind === 'reactNativeBundle' ? { artifactSelectionOwner: 'daemonProjection' } : {}),
            }]),
        ) } },
    });
    const withdrawn = PluginProjectionV2Schema.parse({ v: 2, generation: 2, familiesById: {} });
    let installed = true;
    packaged.machineRpc.mockImplementation(request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: installed ? wire : withdrawn };
        }
        if (request.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) {
            const query = DaemonPluginUiArtifactBytesReadRequestSchema.parse(request.payload);
            expect(query).toMatchObject({ machineId, cacheIdentity: { artifactDigest: graph.digest } });
            return DaemonPluginUiArtifactBytesReadResponseSchema.parse({
                ok: true, artifactFamily: 'reactNative', cacheIdentity: { artifactDigest: graph.digest },
                artifact: { artifactKind: 'reactNativeBundle', digest: graph.digest, format: 'plainJs', byteSize: bundle.byteLength },
                files: graph.files.map(file => ({ ...file, bytesBase64: encodeBase64(bundle) })),
            });
        }
    });
    return { materialization, withdraw: () => { installed = false; } };
}

// Read the cold declaration before the mounted Environment fixtures warm the bundled declaration cache.
it('presents a retryable declaration read failure on a cold Account route and admits the declaration on Retry', async () => {
    const read = createDeferred<void>();
    packaged.declarationRead = read.promise;
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const screen = await renderScreen(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(
            'plugin-surface-unavailable-diagnostic-plugin_ui_declaration_pending',
        )).toBeTruthy());
        await act(async () => read.reject(Object.assign(new Error('Bundle fetch unavailable'), { code: 'ERR_NETWORK' })));
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-plugin_ui_artifact_invalid')).toBeNull();
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-artifact_source_unavailable')).toBeTruthy();
        });
        packaged.declarationRead = null;
        await act(async () => { screen.pressByTestId('plugin-surface-unavailable-action'); });
        const reader = readPluginAccountAvailability(scope);
        await waitForHomeGovernance(() => {
            expect(reader.readCurrentAccountExecution('happier.fixture')).toMatchObject({ kind: 'available' });
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-artifact_source_unavailable')).toBeNull();
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-plugin_ui_declaration_pending')).toBeNull();
        });
    } finally {
        read.resolve(undefined);
        await screen.unmount();
    }
});

it('loads a cold bundled widget once and enables its projected client Action without a Machine', async () => {
    const pluginId = 'happier.cold-widget-fixture';
    const placementId = `surfacePlacement:${pluginId}:chart`;
    const read = createDeferred<void>();
    packaged.declarationLoads.length = 0;
    packaged.declarationRead = read.promise;
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const reader = readPluginAccountAvailability(scope);
    expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({
        kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
    const coldRenderer = reader.readAccountUiProjection()?.surfacePlacementsById[placementId]?.renderer;
    expect(coldRenderer).toMatchObject({ kind: 'declarative' });
    expect(coldRenderer).not.toHaveProperty('model');
    function Widget() {
        const shell = useAppShellPluginUiProjection(value => value);
        const placement = shell.pluginUiProjection?.surfacePlacementsById[placementId];
        return placement ? <PluginSurfacePlacementHost placement={placement} pluginUiProjection={shell.pluginUiProjection}
            inlineMount={{ role: 'widget', presentation: 'content' }}
            machineId={null} serverId={scope.serverId} platform="web" projectionInteractionEnabled={shell.interactionEnabled} /> : null;
    }
    const screen = await renderScreen(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <Widget />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-declarative_model_unavailable')).toBeNull();
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-plugin_ui_declaration_pending')).toBeTruthy();
            expect(packaged.declarationLoads).toEqual([pluginId]);
        });
        await act(async () => { read.resolve(undefined); });
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('plugin-surface-unavailable-diagnostic-plugin_ui_declaration_pending')).toBeNull();
            expect(screen.findAllByProps({ children: 'Admitted widget model' })).not.toHaveLength(0);
        });
        expect(packaged.declarationLoads).toEqual([pluginId]);
        const actionId = `${pluginId}/open-view`;
        expect(reader.readAccountUiProjection()?.actionsById[actionId]).toMatchObject({
            execution: { target: 'client' }, available: true,
        });
        const action = screen.findByTestId(`plugin-declarative-action:${actionId}`);
        expect(action).toBeTruthy();
        expect(action?.props.disabled).toBe(false);
    } finally {
        packaged.declarationRead = null;
        read.resolve(undefined);
        await screen.unmount();
    }
});

it('does not fetch an execution declaration for a Home glance or a hidden Account surface', async () => {
    const pluginId = 'happier.pointless-fixture';
    const read = createDeferred<void>();
    packaged.declarationLoads.length = 0;
    packaged.declarationRead = read.promise;
    const requests: (readonly string[] | undefined)[] = [];
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page',
        httpAnswers: {
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`]: {
                select: input => {
                    const body = PluginAvailabilityMaterializationsReadActionInputV1Schema.parse(input);
                    requests.push(body.pluginIds);
                    return { body: { availabilityCursor: 1, snapshots: [], releases: [], inventoryComplete: true } };
                },
            },
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`]: {
                body: { availabilityCursor: 1, pluginIds: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null,
                    release: null, packageAssets: [], uiArtifacts: [],
                } }], failedPluginIds: [], nextCursor: null },
            },
        },
    });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS.find(item => item.pluginId === pluginId)!;
    const machineProjection = normalizePluginInstalledUiDeclarations(declaration.entriesById);
    const glance = machineProjection.surfacePlacementsById[`surfacePlacement:${pluginId}:home-glance`]!;
    const reader = readPluginAccountAvailability(scope);
    expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({
        kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
    const accountProjection = reader.readAccountUiProjection()!;
    const accountPlacement = accountProjection.surfacePlacementsById[`surfacePlacement:${pluginId}:machine-page`]!;
    let presentAccountSurface!: () => void;
    function Home() {
        const [presented, setPresented] = React.useState(false);
        presentAccountSurface = () => setPresented(true);
        return <>
            <PluginSurfacePlacementHost placement={glance} pluginUiProjection={machineProjection}
                inlineMount={{ role: 'widget', presentation: 'content' }}
                machineId={null} serverId={scope.serverId} platform="web" />
            <PluginSurfaceFocusEligibilityProvider active={presented}>
                <PluginSurfacePlacementHost placement={accountPlacement} pluginUiProjection={accountProjection}
                    machineId={null} serverId={scope.serverId} platform="web" />
            </PluginSurfaceFocusEligibilityProvider>
        </>;
    }
    const screen = await renderWithAppProviders(<AppPaneProvider><Home /></AppPaneProvider>);
    try {
        await flushHookEffects();
        expect(packaged.declarationLoads).toEqual([]);
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Home status');
        await waitForHomeGovernance(() => expect(requests).toEqual([[pluginId]]));
        await act(async () => { presentAccountSurface(); });
        await waitForHomeGovernance(() => expect(packaged.declarationLoads).toEqual([pluginId]));
        await act(async () => { read.resolve(undefined); });
        await waitForHomeGovernance(() => expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' }));
        expect(packaged.declarationLoads).toEqual([pluginId]);
        expect(requests).toEqual([[pluginId]]);
    } finally {
        packaged.declarationRead = null;
        read.resolve(undefined);
        await screen.unmount();
    }
});

it.each(['platform', 'machine-context', 'machine'] as const)('mounts an admitted %s Environment page and retires demand on close or withdrawal', async placement => {
    const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } =
        await import('@happier-dev/deployment-protocol/v1');
    const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
    const { DeploymentEnvironmentDetail } = await import('@/components/projects/deployments/DeploymentEnvironmentDetail');
    const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
    const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
    const pluginId = placement === 'machine' ? 'acme.machine-deploy' : 'happier.deploy.vercel';
    const machineId = 'target-machine';
    const serverId = 'srv_bundled_account_page';
    const features = (nativeRendererEnabled: boolean) => createRootLayoutFeaturesResponse({ features: {
        plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true },
            reactNativeBundles: { enabled: nativeRendererEnabled } } },
        machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
    } });
    await account.restore({ machines: placement === 'platform' ? [] : [
        createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState }),
    ], features: features(true), serverIdentityId: serverId });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the fixture Account to own this read');
    const scope = lifetime.scope;
    const installed = placement === 'machine' ? await serveInstalledEnvironmentPlugin(pluginId, serverId, machineId) : null;
    const disabledIntent = (availabilityCursor: number) => ({ pluginId: 'happier.fixture',
        response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor,
            hostingCapability: { enabled: false }, intent: { pluginId: 'happier.fixture', desiredVersion: null,
                enabled: false, offlineUiHosting: 'enabled', writableCollections: [], revision: 'environment-uninstalled' },
            release: null, uiArtifacts: [], packageAssets: [] }) });
    const publishAvailability = (availabilityCursor: number, active: boolean) => {
        const materializations = installed && active ? [installed.materialization] : [];
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor,
            intentReads: installed || !active ? [disabledIntent(availabilityCursor)] : [], materializations,
            snapshots: installed ? [{ serverIdentityId: serverId, machineId, materializations }] : [],
        } });
    };
    publishAvailability(1, true);
    // The page's own plugin deploys this Environment: an Environment page belongs only where its plugin is linked.
    const runtime = createDeploymentTargetLinkHeaderV1({
        source: { kind: 'plugin', contribution: { pluginId: installed ? pluginId : 'happier.fixture', localId: 'runtime' } },
        targetKind: 'vercel',
        machines: [], members: [], state: 'configured', activeDeploymentId: undefined,
        ...(placement !== 'platform' ? { machineId, installationId: 'target-installation' } : {}),
    });
    const detail = createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({ id: runtime.environmentId, serverId: scope.serverId, runtimeTargetLinkId: runtime.id }),
        targetLinks: [],
    });
    const { id, projectSourceId, controllerMachineId, contentArtifactId } = detail.environment;
    const artifacts = await captureLazyActionAccountContext(scope.serverId);
    try {
        await artifacts.createArtifactDocument({
            artifactId: contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
            body: JSON.stringify(detail.content),
        });
        await artifacts.createArtifactDocument({
            artifactId: runtime.contentArtifactId,
            header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Configured Vercel target' },
            body: '{}',
        });
    } finally { artifacts.dispose(); }
    let admit = true;
    account.home.answer(scope.serverId, `GET /v1/deployments/environments/${id}`, { select: () => ({ body: admit
        ? { ok: true, environment: detail.environment, targetLinks: [runtime] }
        : { ok: false, error: 'deployment_access_denied' } }) });
    // A Machine or Compose Environment no plugin deploys: no plugin's Environment page (R20-D7).
    account.home.answer(scope.serverId, 'GET /v1/deployments/environments/unlinked', {
        body: { ok: true, environment: { ...detail.environment, id: 'unlinked', runtimeTargetLinkId: undefined }, targetLinks: [] },
    });
    account.home.answer(scope.serverId, 'GET /v1/deployments/environments/foreign', {
        body: { ok: true, environment: detail.environment, targetLinks: [] },
    });
    for (const [environmentId, addressMismatch] of [
        ['foreign-source', { projectSourceId: 'other-source' }],
        ['foreign-home', { serverId: 'other-home' }],
    ] as const) {
        account.home.answer(scope.serverId, `GET /v1/deployments/environments/${environmentId}`, {
            body: { ok: true, environment: { ...detail.environment, id: environmentId, ...addressMismatch }, targetLinks: [] },
        });
    }
    account.home.answer(scope.serverId, 'GET /v1/deployments/environments', {
        select: (_input, request) => {
            const selected = new URL(request.url).searchParams.getAll('environmentIds').includes(id);
            return { body: { ok: true, nextCursor: null, items: selected ? [detail.environment] : [],
                runtimeTargetLinks: selected ? [runtime] : [] } };
        },
    });
    const controller = createDeploymentReadControllerV1({ scope: { ...scope, projectSourceId },
        transport: createDeploymentReadTransport(lifetime) });
    const navigation = { push: vi.fn<(href: import('expo-router').Href) => void>(), replace: () => {}, back: () => {} };
    const pathname = `/deployments/${projectSourceId}`;
    const render = (environmentId: string, visible = true, pageParams: Record<string, string> = {}) => <AppPaneProvider><AppShellPluginUiProjectionProvider><AccountNoticeInvestigationBoundary>
        <DestinationInstanceContext.Provider value={{ tabId: 'environment', pathname, focused: visible, visible,
            isFocused: () => visible, navigation, ref: { kind: 'route',
                params: { ...pageParams, projectSourceId, serverId: scope.serverId, deploymentEnvironment: environmentId } } }}>
            <DeploymentEnvironmentDetail controller={controller} environmentId={environmentId}
                demand={{ mounted: true, visible, focused: visible }} accountId={scope.accountId}
                serverId={scope.serverId} phone={false} deploy={null} review={{ pendingId: null, open() {}, request() {} }}
                lifetime={lifetime} onOpenReceipt={() => {}} />
        </DestinationInstanceContext.Provider>
    </AccountNoticeInvestigationBoundary></AppShellPluginUiProjectionProvider></AppPaneProvider>;
    const screen = await renderScreen(render(id));
    const pageTestId = installed ? 'installed-deployment-plugin-page' : 'test-deployment-plugin-page';
    const pagePluginId = installed ? pluginId : 'happier.fixture';
    try {
        const target = { kind: 'deploymentEnvironment', serverId: scope.serverId, projectSourceId, environmentId: id, controllerMachineId,
            ...(placement !== 'platform' ? { machineId: runtime.machineId } : {}) };
        await waitForHomeGovernance(() => {
            const failures = screen.findAll(node => typeof node.props.diagnosticCode === 'string')
                .map(node => node.props.diagnosticCode);
            const methods = packaged.machineRpc.mock.calls.map(([request]) => request.method);
            expect(screen.findByTestId(pageTestId), JSON.stringify({ failures, methods, text: screen.getTextContent() })).toBeTruthy();
        });
        expect(screen.getTextContent()).toContain(JSON.stringify(target));
        if (!installed) {
            await screen.pressByTestIdAsync('test-deployment-plugin-action');
            await waitForHomeGovernance(() => expect(JSON.parse(screen.findByTestId('test-deployment-plugin-result')!.props.children))
                .toEqual({ action: { surface: 'ui', caller: 'plugin' }, environmentIds: [id] }));
        }
        const expandButton = `environment-plugin-page-expand:plugin:${pagePluginId}:environment-page`;
        await screen.pressByTestIdAsync(expandButton);
        const expanded = new URL(String(navigation.push.mock.calls[0]?.[0]), 'https://app.example.test');
        expect(expanded.pathname).toBe(pathname);
        expect(Object.fromEntries(expanded.searchParams)).toMatchObject({ serverId: scope.serverId, deploymentEnvironment: id,
            deploymentPlugin: pagePluginId, deploymentPluginPage: 'environment-page' });
        await screen.update(render(id, true, Object.fromEntries(expanded.searchParams)));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(JSON.stringify(target)));
        expect(screen.findByTestId(expandButton)).toBeNull();
        const countResourceReads = () => account.home.requests.filter(request =>
            request.path.startsWith('/v1/deployments/environments?') && new URLSearchParams(request.path.split('?')[1]).has('environmentIds')).length;
        await screen.update(render(id));
        expect(screen.findByTestId(expandButton)).toBeTruthy();
        await screen.update(render(id, true, Object.fromEntries(expanded.searchParams)));
        const mountedRead = async () => {
            await waitForHomeGovernance(() => expect(screen.findByTestId('test-deployment-resource-state')?.props.children).toBe('live'));
            const store = screen.tree.root.findByType(PluginReactNativeSurface).props.privateHostBindings?.resourceStore;
            if (!store) throw new Error('Expected the mounted Environment Resource store');
            const entry = store.getEntry({ hostRead: 'deployments.environments.list', input: {
                serverId: scope.serverId, projectSourceId, environmentIds: [id],
            } });
            expect(entry.getSnapshot().subscription).toBe('live');
            return entry;
        };
        const expandedRead = await mountedRead();
        const invalidate = () => act(async () => { publishHomeAccountChange(scope.serverId); });
        const beforeWake = countResourceReads();
        await invalidate();
        await waitForHomeGovernance(() => expect(countResourceReads()).toBeGreaterThan(beforeWake));
        await screen.update(render(id, false));
        expect(screen.findByTestId(pageTestId)).toBeNull();
        expect(['ended', 'unsupported']).toContain(expandedRead.getSnapshot().subscription);
        const assertIdle = async () => {
            const before = countResourceReads();
            await invalidate();
            await flushHookEffects();
            expect(countResourceReads()).toBe(before);
        };
        await assertIdle();
        await screen.update(render('unlinked'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.header')).toBeTruthy());
        await flushHookEffects();
        expect(screen.findByTestId(pageTestId)).toBeNull();
        expect(screen.findByTestId(expandButton)).toBeNull();
        for (const refused of ['foreign', 'foreign-source', 'foreign-home']) {
            await screen.update(render(refused, true, Object.fromEntries(expanded.searchParams)));
            await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.state')).toBeTruthy());
            expect(screen.findByTestId(pageTestId)).toBeNull();
            await assertIdle();
        }
        await screen.update(render(id));
        await waitForHomeGovernance(() => expect(screen.findByTestId(pageTestId)).toBeTruthy());
        await act(async () => account.publishFeatures(serverId, features(false)));
        await waitForHomeGovernance(() => expect(screen.findByTestId(pageTestId)).toBeNull());
        await assertIdle();
        await act(async () => account.publishFeatures(serverId, features(true)));
        await waitForHomeGovernance(() => expect(screen.findByTestId(pageTestId)).toBeTruthy());
        admit = false;
        await act(async () => controller.invalidate({ environmentId: id, projectSourceId }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.state')).toBeTruthy());
        expect(screen.findByTestId(pageTestId)).toBeNull();
        admit = true;
        await act(async () => controller.invalidate({ environmentId: id, projectSourceId }));
        await waitForHomeGovernance(() => expect(screen.findByTestId(pageTestId)).toBeTruthy());
        const withdrawnRead = await mountedRead();
        await act(async () => {
            if (installed) {
                installed.withdraw();
                publishMachineContributionRegistryProjectionInvalidation({ serverId: scope.serverId, machineId }, 'authority');
            }
            publishAvailability(2, false);
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId(pageTestId)).toBeNull());
        expect(['ended', 'unsupported']).toContain(withdrawnRead.getSnapshot().subscription);
        await assertIdle();
    } finally {
        await screen.unmount();
        controller.retire();
    }
});

afterEach(async () => {
    packaged.declarationRead = null;
    packaged.accountExecutableBytes = null;
    packaged.accountExecutableReads = 0;
    packaged.machineRpc.mockReset();
    clearPluginAccountAvailabilityProjection();
    await account.reset();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
});

it('retains bundled Account custody across admission reads while observing current disablement and Account retirement', () => {
    const scope = { serverId: 'srv-local-a', accountId: 'account-a' } as const;
    const artifactDigest = `sha256:${'b'.repeat(64)}`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'portable', tier: 'reactNative',
        entry: 'react-native/portable/entry.cjs.bundle', digest: artifactDigest,
        files: [{ relativePath: 'react-native/portable/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
        builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, id: 'happier.fixture', version: '1.0.0', displayName: 'Fixture', runtime: { apiVersion: 1 },
        hostAccess: { required: [{ id: 'account-storage', capability: 'storage.account', reason: 'Store notes', scope: { enabled: true } }], optional: [] },
        contributes: { actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui', 'cli'], placementBindings: [],
            dangerLevel: 'safe', hostAccess: ['account-storage'], execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } } }] },
    });
    const digests = vi.spyOn(canonicalDigest, 'computeCanonicalDomainSeparatedHexDigest');
    onTestFinished(() => digests.mockRestore());
    const store = createPluginAccountAvailabilityReaderStore({
        hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
            packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, artifactGraphs: [graph],
            entriesById: projectPluginPortableUiDeclarationsV1(manifest, [graph]) }],
    });
    const initial = { availabilityCursor: 42, intentReads: [], materializations: [], snapshots: [] };
    store.replace({ scope, snapshot: initial });
    const reader = store.bind(scope);
    const selections = Array.from({ length: 201 }, () => store.bind(scope).readCurrentAccountExecution(manifest.id));
    expect(selections.every(selection => selection.kind === 'available')).toBe(true);
    const declarationHashes = digests.mock.calls.filter(([domain]) => domain === 'happier.plugin.account.declaration.v1').length;
    const custodyHashes = digests.mock.calls.filter(([domain]) => domain === 'happier.plugin.account.bundled-custody.v1').length;
    console.info('R-C bundled reader digest counts', { reads: selections.length, declarationHashes, custodyHashes });
    expect(declarationHashes).toBe(0);
    expect(custodyHashes).toBe(0);
    digests.mockClear();
    expect(reader.readCurrentAccountExecutionDeclarations()).toMatchObject([{ kind: 'available', manifest,
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-fixture' } } }]);
    expect(reader.readCurrentArtifact({ pluginId: manifest.id, contributionId: 'read', tier: 'reactNative', platform: 'web' }))
        .toMatchObject({ kind: 'available', artifact: { artifactId: graph.artifactId, digest: graph.digest } });
    expect(reader.readCurrentAccountKvCapability({ pluginId: manifest.id })).toMatchObject({ kind: 'available' });
    expect(reader.readAccountUiProjection()?.actionsById[`${manifest.id}/read`]?.authorization?.serviceAvailability)
        .toEqual([{ id: 'account-storage', required: true, status: 'available' }]);
    const projection = reader.readAccountUiProjection();
    expect(digests).not.toHaveBeenCalled();
    const target = resolveProjectedPluginUiClientExecutables({ actionProjection: projection ? { projection } : null, platform: 'web' })[0];
    expect(target).toBeDefined();
    if (!target) throw new Error('Expected Account executable target');
    const cache = createPluginReactNativeBundleCache();
    const runtimeProjections = createPluginUiReactNativeRuntimeProjectionReconciler({ cache,
        surfaceModules: createPluginReactNativeModuleRegistry() });
    const runtimeSource = runtimeProjections.createSource();
    onTestFinished(runtimeSource.dispose);
    const runtimeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    runtimeSource.update({ projection, accountLifetime: runtimeLifetime, isCurrent: () => true });
    // The real runtime projection owner must admit a dedicated Account
    // executable, without a renderer accidentally retaining the same digest.
    expect(cache.putInstalledArtifact({ identity: target.cacheIdentity, bytes: new Uint8Array([1]), format: 'plainJs',
        accountScope: scope }, cache.captureWriteFence(target.cacheIdentity))).toEqual({ ok: true, cacheKey: graph.digest });
    const admitted = reader.readCurrentAccountExecution(manifest.id);
    const repeated = store.bind(scope).readCurrentAccountExecution(manifest.id);
    expect(admitted.kind).toBe('available');
    expect(repeated.kind).toBe('available');
    if (admitted.kind !== 'available' || repeated.kind !== 'available') throw new Error('Expected bundled custody');
    expect(repeated.sourceCustody).toBe(admitted.sourceCustody);
    expect(repeated.manifest).toBe(admitted.manifest);
    const disabled = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
        availabilityCursor: 42, hostingCapability: { enabled: false },
        intent: { pluginId: manifest.id, desiredVersion: null, enabled: false, offlineUiHosting: 'enabled',
            writableCollections: [], revision: 'intent-1' },
        release: null, uiArtifacts: [], packageAssets: [],
    });
    store.replace({ scope, snapshot: { ...initial,
        intentReads: [{ pluginId: manifest.id, response: disabled }] } });
    expect(reader.readCurrentAccountExecution(manifest.id)).toEqual({ kind: 'unavailable', code: 'plugin_disabled' });
    expect(reader.readCurrentArtifact({ pluginId: manifest.id, contributionId: 'read', tier: 'reactNative', platform: 'web' }))
        .toMatchObject({ kind: 'unavailable' });
    const disabledProjection = reader.readAccountUiProjection();
    runtimeSource.update({ projection: disabledProjection, accountLifetime: runtimeLifetime, isCurrent: () => true });
    // Bytes outlive a withdrawn source. The Account's enabled plugins, as App Shell publishes them, release them.
    expect(cache.readInstalledArtifact(target.cacheIdentity)).not.toBeNull();
    runtimeProjections.retainEnabledPlugins(runtimeLifetime, new Set(Object.entries(disabledProjection?.installedPackagesById ?? {})
        .filter(([, installed]) => installed.enabled).map(([pluginId]) => pluginId)));
    expect(cache.readInstalledArtifact(target.cacheIdentity)).toBeNull();
    store.replace({ scope: { ...scope, accountId: 'account-b' }, snapshot: initial });
    expect(reader.readCurrentAccountExecution(manifest.id))
        .toEqual({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
    store.clear();
    expect(reader.readCurrentAccountExecution(manifest.id))
        .toEqual({ kind: 'unavailable', code: 'account_availability_not_loaded' });
});

it('reuses bundled digests through current mounted admission while checking every access and remaining idle without polling', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_account_admission_counts' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const snapshot = { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] };
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot });
    const { readPluginAccountAvailability } = await import('./projection');
    const owner = await import('@happier-dev/protocol/plugins/availability');
    const crypto = await import('@happier-dev/protocol/crypto/canonicalDigest');
    const { createBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
    const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
    const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
    const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
    const selected = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution('happier.fixture');
    if (selected.kind !== 'available') throw new Error('Expected bundled Account admission');
    const digests = vi.spyOn(crypto, 'computeCanonicalDomainSeparatedHexDigest');
    const selections = vi.spyOn(owner, 'resolvePluginAccountExecutionSelectionV1');
    // The physical host-currentness port is a genuine mount boundary. Internal admission stays real.
    const hostCurrent = vi.fn(() => true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    const controller = createBoundPluginSurfaceController({ facts: {
        pluginId: 'happier.fixture', contributionId: 'account-page', surfaceId: 'account-admission-counts',
        placement: 'browserSurface', platform: 'web', channel: 'internal', serverId: lifetime.scope.serverId,
        accountLifetime: lifetime, occurrenceId: selected.custodyId,
        accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
        interactionEnabled: true, daemonInteractionEnabled: false, isHostCurrent: hostCurrent,
    } });
    try {
        const baseline = selections.mock.calls.length;
        const checks = Array.from({ length: 200 }, () => controller.isCurrent());
        expect(checks.every(Boolean)).toBe(true);
        expect(selections.mock.calls.length - baseline).toBe(200);
        const beforeIdle = hostCurrent.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        const idleChecks = hostCurrent.mock.calls.length - beforeIdle;
        expect(idleChecks).toBe(0);
        vi.useRealTimers();
        const surface = createPluginSurfaceContextFixture({ target: { kind: 'app' } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface,
            requestSurface: controller.surfaceContext, installedMethods: controller.installedMethods,
            getInstalledMethods: () => controller.installedMethods, getAdmissionMethods: () => controller.admissionMethods,
            isCurrent: controller.isCurrent, handleRequest: controller.hostApi.handleRequest,
            requestIdPrefix: 'bundled-admission-counts',
        });
        try {
            let before = hostCurrent.mock.calls.length;
            adapter.api.version();
            const versionChecks = hostCurrent.mock.calls.length - before;
            before = hostCurrent.mock.calls.length;
            await adapter.api.context();
            const pluginCallChecks = hostCurrent.mock.calls.length - before;
            before = hostCurrent.mock.calls.length;
            await controller.hostApi.handleRequest({ version: 1, requestId: 'bundled-context-counts',
                surface: controller.surfaceContext, method: 'context', payload: {} });
            const hostRequestChecks = hostCurrent.mock.calls.length - before;
            const renderContext = Object.freeze({ plugin: { id: 'happier.fixture', version: selected.manifest.version },
                surface, hostApi: adapter.api, signal: new AbortController().signal });
            const module = { renderSurface: () => React.createElement('Text', { testID: 'admission-counts-surface' }) };
            const element = () => <PluginReactNativeSurface surfaceId="account-admission-counts"
                decision={{ state: 'load', reason: 'compatible', diagnostics: [] }} renderContext={renderContext} module={module} />;
            const screen = await renderWithAppProviders(element());
            try {
                await flushHookEffects({ cycles: 3 });
                before = hostCurrent.mock.calls.length;
                for (let index = 0; index < 3; index += 1) await screen.update(element());
                const renderChecks = hostCurrent.mock.calls.length - before;
                console.info('R-C mounted bundled admission counts', { directChecks: 200, idleMs: 60_000,
                    idleChecks, versionChecks, pluginCallChecks, hostRequestChecks, renders: 3, renderChecks, digestCalls: digests.mock.calls.length });
                expect(hostRequestChecks).toBe(1);
                expect(screen.tree.root.findAllByProps({ testID: 'admission-counts-surface' })).toHaveLength(1);
                expect(digests).not.toHaveBeenCalled();
                replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: { ...snapshot, availabilityCursor: 2,
                    intentReads: [{ pluginId: 'happier.fixture', response: owner.PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                        availabilityCursor: 2, hostingCapability: { enabled: false },
                        intent: { pluginId: 'happier.fixture', desiredVersion: null, enabled: false, offlineUiHosting: 'disabled',
                            writableCollections: [], revision: 'disabled' }, release: null, packageAssets: [], uiArtifacts: [],
                    }) }] } });
                expect(controller.isCurrent()).toBe(false);
                expect(adapter.api.version().methods).toEqual([]);
                await expect(adapter.api.context()).rejects.toMatchObject({ code: 'stale_surface' });
                expect(digests).not.toHaveBeenCalled();
            } finally { await screen.unmount(); }
        } finally { adapter.dispose(); }
    } finally { vi.useRealTimers(); controller.dispose(); }
});

it('reuses prepared Account target semantics across unchanged mounted contribution reads', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const { readPluginAccountAvailability, retirePluginAccountAvailabilityProjection } = await import('./projection');
    const { readMountedAccountTargetedContributions } = await import('@/components/plugins/surfaces/mountedAccountTargetedContributions');
    const availability = readPluginAccountAvailability(lifetime.scope);
    const selected = await availability.ensureCurrentAccountExecution('happier.fixture');
    if (selected.kind !== 'available') throw new Error('Expected current Account target');
    const read = () => readMountedAccountTargetedContributions({ pluginId: 'happier.fixture',
        origin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
        accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: lifetime.isCurrent });
    expect((await read()).targetedSurfaceMounts).toHaveLength(1);
    const schemaParses = vi.spyOn(PluginJsonSchemaV2Schema, 'safeParse');
    onTestFinished(() => schemaParses.mockRestore());
    for (let index = 0; index < 100; index += 1) expect((await read()).targetedSurfaceMounts).toHaveLength(1);
    expect(schemaParses).not.toHaveBeenCalled();
    retirePluginAccountAvailabilityProjection(['happier.fixture']);
    await expect(read()).rejects.toMatchObject({ code: 'plugin_action_generation_retired' });
});

it('keeps its bundled self-detail through late development target-custody publication', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_self_detail_custody' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const { readPluginAccountAvailability } = await import('./projection');
    const { readMountedAccountTargetedContributions } = await import('@/components/plugins/surfaces/mountedAccountTargetedContributions');
    const { prepareTargetedSurfaceMounts } = await import('@/components/plugins/surfaces/mountedTargetedContributions');
    const { readTargetedPluginSurfaceReactMountRequest } = await import('@/components/plugins/surfaces/TargetedPluginSurfaceHost');
    const { DaemonPluginTargetedSourceDeclarationV1Schema, DaemonPluginUiTargetedContributionsReadRequestSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { RPC_METHODS} = await import('@happier-dev/protocol/rpc/methods');
    const selected = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution('happier.fixture');
    if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'bundled_first_party') throw new Error('Expected bundled Account source');
    const machineCustody = { kind: 'development' as const, registeredRootId: 'external-development-root' };
    const declaration = DaemonPluginTargetedSourceDeclarationV1Schema.parse({
        occurrenceId: 'machine-target-current', sourceCustody: machineCustody,
        manifest: { id: selected.manifest.id, contributes: { actions: selected.manifest.contributes.actions,
            pluginContributionPoints: selected.manifest.contributes.pluginContributionPoints,
            targetedPluginContributions: selected.manifest.contributes.targetedPluginContributions,
            ui: { renderers: selected.manifest.contributes.ui.renderers } } },
    });
    packaged.machineRpc.mockImplementation(request => {
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
        const query = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
        if (query.readMode !== 'sourceDeclarations') throw new Error('An Account child must not borrow a Machine mount');
        return { status: 'sourceDeclarations', pluginId: selected.manifest.id, sourceDeclarations: [declaration] };
    });
    const read = (withMachine: boolean) => readMountedAccountTargetedContributions({
        pluginId: selected.manifest.id, origin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
        accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: lifetime.isCurrent,
        ...(withMachine ? { machine: { machineId: 'selected-machine', serverId: lifetime.scope.serverId } } : {}),
    });
    for (const withMachine of [false, true]) {
        const published = await read(withMachine);
        expect(published.targetedContributions.target.sourceCustody).toEqual(withMachine ? machineCustody : selected.sourceCustody);
        const surface = published.targetedContributions.points[0]!.protocols[0]!.contributions[0]!.surfaces[0]!;
        expect(surface.contributor.sourceCustody).toEqual(selected.sourceCustody);
        const request = readTargetedPluginSurfaceReactMountRequest({ presentation: { surface, input: { id: 'personal' } },
            target: published.targetedContributions.target, mounts: prepareTargetedSurfaceMounts(published.targetedSurfaceMounts) });
        expect(request, 'the exact rematch must retain the Account child after Machine custody arrives').not.toBeNull();
        expect(request?.mount.mount.accountExecutionOrigin?.sourceCustody).toEqual(selected.sourceCustody);
    }
});

it('keeps the Account page and records the typed cause when the Machine declarations answer is unreadable', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_unreadable_machine' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const { readPluginAccountAvailability } = await import('./projection');
    const { readMountedAccountTargetedContributions } = await import('@/components/plugins/surfaces/mountedAccountTargetedContributions');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const selected = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution('happier.fixture');
    if (selected.kind !== 'available') throw new Error('Expected bundled Account source');
    const origin = { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
    const read = () => readMountedAccountTargetedContributions({ pluginId: selected.manifest.id, origin,
        accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: lifetime.isCurrent,
        machine: { machineId: 'unreadable-machine', serverId: lifetime.scope.serverId } });
    // A daemon row whose declared schema is missing fails the whole answer's parse.
    packaged.machineRpc.mockImplementation(request => {
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
        return { status: 'sourceDeclarations', pluginId: selected.manifest.id, sourceDeclarations: [{ occurrenceId: 'machine-current',
            sourceCustody: { kind: 'development', registeredRootId: 'root' }, manifest: { id: selected.manifest.id,
                contributes: { actions: [{ id: 'broken', inputSchema: null }] } } }] };
    });
    const unreadable = await read();
    expect(packaged.machineRpc).toHaveBeenCalledWith(expect.objectContaining({
        method: RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ,
        payload: expect.objectContaining({ machineId: 'unreadable-machine', pluginId: selected.manifest.id, readMode: 'sourceDeclarations' }),
    }));
    expect(unreadable.targetedContributions.target.sourceCustody).toEqual(selected.sourceCustody);
    expect(unreadable.machineDeclarationReadFailure).toEqual({ machineId: 'unreadable-machine', code: 'plugin_daemon_invalid_response' });

    // A daemon waiting for an encryption-change confirmation keeps its typed refusal too.
    packaged.machineRpc.mockImplementation(() => ({ error: 'Encryption change not confirmed', errorCode: 'account_mode_downgrade_unverified' }));
    expect((await read()).machineDeclarationReadFailure)
        .toEqual({ machineId: 'unreadable-machine', code: 'account_mode_downgrade_unverified' });

    // Offline and transport failures keep today's behavior: no invalid-response cause.
    packaged.machineRpc.mockImplementation(() => { throw new Error('transport closed'); });
    expect((await read()).machineDeclarationReadFailure).toBeNull();
});

it.each([
    ['qualified with Machine', true, 'qualified'], ['qualified no Machine', false, 'qualified'], ['bare local no Machine', false, 'bare'],
    ['bare host Action precedence', false, 'host'], ['explicit local host-name no Machine', false, 'explicit'],
] as const)('keeps Account child authority while routing its nested source: %s', async (_label, withMachine, reference) => {
    const nestedAction = reference === 'bare' ? 'nested-local' : reference === 'host' ? 'nested-host'
        : reference === 'explicit' ? 'nested-explicit' : 'nested';
    const invokeTestId = reference === 'bare' ? 'account-detail-local-machine-invoke' : reference === 'host'
        ? 'account-detail-host-invoke' : reference === 'explicit' ? 'account-detail-explicit-invoke' : 'account-detail-invoke';
    const machineId = 'provider-machine';
    await account.restore({ machines: withMachine ? [createMachineFixture({ id: machineId, active: true, activeAt: Date.now() })] : [],
        features: enabledPluginFeatures, serverIdentityId: 'srv_account_child' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const { readPluginAccountAvailability } = await import('./projection');
    const { readMountedAccountTargetedContributions } = await import('@/components/plugins/surfaces/mountedAccountTargetedContributions');
    const { prepareTargetedSurfaceMounts } = await import('@/components/plugins/surfaces/mountedTargetedContributions');
    const { readTargetedPluginSurfaceReactMountRequest } = await import('@/components/plugins/surfaces/TargetedPluginSurfaceHost');
    const [{ PluginProjectedActionV2Schema}, { RPC_METHODS}] = await Promise.all([import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/rpc/methods')]);
    const { DaemonPluginStructuredMessageActionExecuteRequestSchema } = await import('@happier-dev/protocol/plugins/actions/daemonInvocationV1');
    const selected = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution('happier.fixture');
    if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'bundled_first_party') throw new Error('Expected admitted Account bundle');
    const origin = { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
    const projected = await readMountedAccountTargetedContributions({ pluginId: 'happier.fixture', origin,
        accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: lifetime.isCurrent });
    const surface = projected.targetedContributions.points[0]!.protocols[0]!.contributions[0]!.surfaces[0]!;
    const request = readTargetedPluginSurfaceReactMountRequest({ presentation: { surface, input: { id: 'personal' } },
        target: projected.targetedContributions.target, mounts: prepareTargetedSurfaceMounts(projected.targetedSurfaceMounts) });
    if (!request) throw new Error('Expected exact admitted child');
    const provider = PluginProjectedActionV2Schema.parse({ id: 'list', pluginId: 'acme.provider-source',
        occurrenceId: 'provider-current', title: 'List', scopes: ['global'], surfaces: ['plugin'], placementBindings: [], dangerLevel: 'safe',
        execution: { target: 'daemon' }, available: true, executionOrigin: { serverIdentityId: 'srv_account_child',
            sourceRef: { machineId, pluginId: 'acme.provider-source', sourceCustody: { kind: 'development', registeredRootId: 'provider-root' } } },
        authorization: { generation: { targetGeneration: 'provider-current', desiredGeneration: 'provider-current', appliedGeneration: 'provider-current' },
            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } });
    const pluginProjectionV2 = { v: 2 as const, generation: 1, installedPackagesById: {}, agentsById: {},
        actionsById: { 'acme.provider-source/list': provider }, resourcesById: {}, settingsById: {}, diagnostics: [], familiesById: {} };
    const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
    const { createInstalledPluginUiProjectionPublication } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { createPluginActionInputSelectionFactsPublication } = await import('@/components/plugins/surfaces/pluginActionInputSelectionFacts');
    const inputs = publishDaemonMergedProjectionInputs({ projection: pluginProjectionV2 });
    const pluginUiProjection = createInstalledPluginUiProjectionPublication().publish(
        [readPluginAccountAvailability(lifetime.scope).readAccountUiProjection()!], inputs.pluginUiProjection,
    );
    const actionInputSelectionFactsKey = createPluginActionInputSelectionFactsPublication().publish({
        pluginProjectionById: inputs.pluginProjectionById,
        translationsByPluginId: pluginUiProjection?.translationsByPluginId,
        targetedContributions: request.mount.mount.contributorTargetedContributions,
        targetPluginId: request.mount.mount.contributor.pluginId,
    });
    const invocations: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
    packaged.machineRpc.mockImplementation(rpc => {
        if (rpc.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: { type: 'object', additionalProperties: false } };
        if (rpc.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            invocations.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(rpc.payload));
            return { ok: true, result: { rows: ['provider'] } };
        }
        throw new Error(`Unexpected Machine method ${rpc.method}`);
    });
    let transportCurrent = true;
    const screen = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
        <PluginSurfaceHost targetedMount={{ request, physicalTarget: { kind: 'app' }, parentLifetime: lifetime,
            pluginProjectionV2, pluginProjectionById: inputs.pluginProjectionById, pluginUiProjection, actionInputSelectionFactsKey,
            runtimeComposerAttachmentsById: inputs.pluginUiProjection.composerAttachmentsById,
            isExecutionOriginCurrent: () => transportCurrent }}
            machineId={withMachine ? machineId : null} serverId={lifetime.scope.serverId} platform="web" projectionInteractionEnabled />
    </AppShellPluginUiProjectionProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'account-detail-invoke' })).toHaveLength(1);
            const nested = readCurrentAppShellPluginUiProjection()?.actionsById[`happier.fixture/${nestedAction}`];
            expect(nested).toBeDefined();
            expect(nested && resolvePluginUiClientActionRegistration({ action: nested, platform: resolvePluginUiClientExecutablePlatform() })).not.toBeNull();
        });
        packaged.machineRpc.mockClear();
        await act(async () => { await screen.tree.root.findByProps({ testID: invokeTestId }).props.onPress(); });
        const result = JSON.parse(screen.tree.root.findByProps({ testID: 'account-detail-result' }).props.children);
        expect(result).toEqual(withMachine ? { rows: ['provider'] } : {
            code: reference === 'host' ? 'invalid_parameters' : 'plugin_action_machine_required',
        });
        expect(invocations).toHaveLength(withMachine ? 1 : 0);
        if (withMachine) {
            expect(invocations[0]).toMatchObject({ machineId, executionSurface: 'ui', invocation: {
                kind: 'clientPluginAction', clientActionBinding: { pluginId: 'happier.fixture', sourceCustody: { kind: 'bundled_first_party' } },
            } });
            transportCurrent = false;
            await act(async () => { await screen.tree.root.findByProps({ testID: 'account-detail-invoke' }).props.onPress(); });
            expect(invocations).toHaveLength(1);
            expect(screen.tree.root.findAllByProps({ testID: 'account-detail' })).toHaveLength(1);
            await act(async () => { await screen.tree.root.findByProps({ testID: 'account-detail-local-invoke' }).props.onPress(); });
            expect(JSON.parse(screen.tree.root.findByProps({ testID: 'account-detail-result' }).props.children))
                .toEqual({ surface: 'ui', caller: 'plugin' });
        } else expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it.each([false, true])('invokes an Account Action from the real mounted Account page with unavailable Machine presence: %s', async hasOfflineMachine => {
    await account.restore({ machines: hasOfflineMachine ? [createMachineFixture({ id: 'offline-account-neighbor',
        active: false, activeAt: 0 })] : [], features: enabledPluginFeatures, serverIdentityId: 'srv_account_page_execution' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'account-page-invoke' })).toHaveLength(1);
        });
        const action = readCurrentAppShellPluginUiProjection()?.actionsById['happier.fixture/read'];
        expect(action).toBeDefined();
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(action && resolvePluginUiClientActionRegistration({ action, platform: resolvePluginUiClientExecutablePlatform() })).not.toBeNull();
        });
        packaged.machineRpc.mockClear();
        await act(async () => { await screen.tree.root.findByProps({ testID: 'account-page-invoke' }).props.onPress(); });
        expect(screen.tree.root.findByProps({ testID: 'account-page-result' }).props.children)
            .toBe(JSON.stringify({ surface: 'ui', caller: 'plugin' }));
        expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it('waits for lazy Account registration from a physical page with its own routed credential lifetime', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_lazy_account_page' });
    let releaseBytes!: () => void;
    packaged.accountExecutableBytes = new Promise<void>(resolve => { releaseBytes = resolve; });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'account-page-invoke' })).toHaveLength(1);
        });
        const action = readCurrentAppShellPluginUiProjection()!.actionsById['happier.fixture/read']!;
        expect(resolvePluginUiClientActionRegistration({ action, platform: 'web' })).not.toBeNull();
        expect(packaged.accountExecutableReads).toBe(0);
        let read!: Promise<void>;
        await act(async () => {
            read = screen.tree.root.findByProps({ testID: 'account-page-invoke' }).props.onPress();
        });
        expect(screen.tree.root.findAllByProps({ testID: 'account-page-result' }),
            'a mounted read must remain pending until its exact registration commits').toHaveLength(0);
        await act(async () => { releaseBytes(); await read; });
        expect(screen.tree.root.findByProps({ testID: 'account-page-result' }).props.children)
            .toBe(JSON.stringify({ surface: 'ui', caller: 'plugin' }));
        expect(packaged.accountExecutableReads).toBe(1);
        expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { releaseBytes(); await screen.unmount(); }
});

it.each(['admitted', 'cancelled', 'refused', 'retired'] as const)('settles one cold Session observer from real lazy Account registration (%s)', async settlement => {
    const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { CurrentUiContextActionHost } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
    const { observeCurrentUiContextContributedAction } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_cold_session_observer' });
    const credentials = await TokenStorage.getCredentials();
    let releaseBytes!: () => void;
    let refuseBytes!: (error: Error) => void;
    packaged.accountExecutableBytes = new Promise<void>((resolve, reject) => { releaseBytes = resolve; refuseBytes = reject; });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const screen = await renderWithAppProviders(<InjectedAuthProvider credentials={credentials}><MainAppTabStateProvider><AppPaneProvider><AppShellPluginUiProjectionProvider>
        <CurrentUiContextProvider><CurrentUiContextActionHost />
            <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
        </CurrentUiContextProvider>
    </AppShellPluginUiProjectionProvider></AppPaneProvider></MainAppTabStateProvider></InjectedAuthProvider>);
    const controller = new AbortController();
    const invalidations = vi.fn();
    let attachment: Awaited<ReturnType<typeof observeCurrentUiContextContributedAction>> | undefined;
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'account-page-invoke' })).toHaveLength(1);
        });
        const action = readCurrentAppShellPluginUiProjection()!.actionsById['happier.fixture/read']!;
        expect(action).toBeDefined();
        expect(readCurrentAppShellPluginUiProjection({ scope: lifetime.scope, declarationsOnly: true })?.actionsById['happier.fixture/read']).toBe(action);
        expect(resolvePluginUiClientActionRegistration({ action, platform: 'web' })).not.toBeNull();
        expect(packaged.accountExecutableReads).toBe(0);
        const results: unknown[] = [];
        const request = {
            action: { pluginId: 'happier.fixture', localId: 'read' }, input: {}, defaultSessionId: 'cold-session',
            signal: controller.signal, isCurrent: lifetime.isCurrent, invalidate: invalidations,
        };
        const hostAction = { execute: createFrontDoorActionExecute(), context: {
            surface: 'ui' as const, ...lifetime.scope, expectedAccountId: lifetime.scope.accountId, defaultSessionId: 'cold-session',
        } };
        await expect(observeCurrentUiContextContributedAction({ ...request,
            action: { pluginId: 'happier.fixture', localId: 'absent' } }, hostAction))
            .rejects.toMatchObject({ code: 'contributed_action_unavailable', retryable: false });
        const observing = observeCurrentUiContextContributedAction(request, hostAction);
        void observing.then(value => { attachment = value; results.push('attached'); }, error => { results.push(error); });
        await flushHookEffects();
        expect(results, 'declared Account Action with pending executable bytes must not be terminal absence').toEqual([]);
        if (settlement === 'admitted') {
            await act(async () => { releaseBytes(); await observing; });
            expect(results).toEqual(['attached']);
            expect(invalidations).toHaveBeenCalledTimes(1);
        } else {
            await act(async () => {
                if (settlement === 'cancelled') controller.abort();
                else if (settlement === 'retired') retireActiveServerAccountScopeLifetime();
                else refuseBytes(new Error('Account artifact boundary refused'));
                await expect(observing).rejects.toMatchObject({ code: settlement === 'refused'
                    ? 'artifact_source_unavailable' : 'plugin_action_generation_retired', retryable: false });
            });
            expect(attachment).toBeUndefined();
            expect(invalidations).not.toHaveBeenCalled();
            await act(async () => { releaseBytes(); });
            expect(invalidations).not.toHaveBeenCalled();
        }
        expect(packaged.machineRpc).not.toHaveBeenCalled();
        await attachment?.dispose();
    } finally { controller.abort(); releaseBytes(); await attachment?.dispose(); await screen.unmount(); }
});

it('uses the current Machine action map on a pointless physical surface while retaining Account callees', async () => {
    const pluginId = 'happier.pointless-fixture';
    const machineId = 'current-pointless-machine';
    await account.restore({ machines: [createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState })],
        features: createRootLayoutFeaturesResponse({ features: {
            plugins: enabledPluginFeatures.features.plugins,
            machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
        } }),
        serverIdentityId: 'srv_pointless_machine' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS.find(row => row.pluginId === pluginId)!;
    const [{ PluginProjectionV2Schema}, { RPC_METHODS}] = await Promise.all([import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/rpc/methods')]);
    const { DaemonPluginUiArtifactBytesReadRequestSchema, DaemonPluginUiArtifactBytesReadResponseSchema,
        DaemonPluginActionSchemasReadRequestSchema, DaemonPluginActionSchemasReadResponseSchema,
    } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { DaemonPluginStructuredMessageActionExecuteRequestSchema } = await import('@happier-dev/protocol/plugins/actions/daemonInvocationV1');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
    const { readPluginAccountAvailability } = await import('./projection');
    const sourceCustody = { kind: 'development' as const, registeredRootId: 'pointless-source-root' };
    const origin = (id: string) => ({ serverIdentityId: 'srv_pointless_machine', sourceRef: { machineId,
        pluginId: id, sourceCustody } });
    const providerId = 'acme.provider-source';
    const provider = { id: 'list', pluginId: providerId, occurrenceId: 'provider-current', title: 'List',
        scopes: ['global'], surfaces: ['plugin'], placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' },
        available: true, executionOrigin: origin(providerId),
        authorization: { generation: { targetGeneration: 'provider-current', desiredGeneration: 'provider-current', appliedGeneration: 'provider-current' },
            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } };
    const wire = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: Object.fromEntries([pluginId, providerId].map(id => [id, { id, displayName: id,
            version: '1.0.0', enabled: true, source: { kind: 'localPath', locator: 'pointless-source-root' },
            occurrenceId: id === pluginId ? 'page-current' : 'provider-current', sourceCustody,
            executionOrigin: origin(id), declaresContributionPoints: false }])),
        actionsById: { [`${providerId}/list`]: provider },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(Object.entries(declaration.entriesById)
            .map(([id, entry]) => [id, { ...entry, occurrenceId: 'page-current', executionOrigin: origin(pluginId) }])) } },
    });
    const inputs = publishDaemonMergedProjectionInputs({ projection: wire });
    const union = unionPluginUiProjections([{ machineId, serverId: lifetime.scope.serverId,
        serverIdentityId: 'srv_pointless_machine', projection: inputs.pluginUiProjection,
        phase: 'current', interactionEnabled: true }]);
    const globalProjection = mergeInstalledPluginUiProjections(
        [readPluginAccountAvailability(lifetime.scope).readAccountUiProjection()!], union.pluginUiProjection,
    )!;
    expect(inputs.pluginUiProjection.actionsById[`${providerId}/list`]?.occurrenceId).toBe('provider-current');
    expect(globalProjection.actionsById[`${providerId}/list`]?.occurrenceId).toBeUndefined();
    const invocations: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
    packaged.machineRpc.mockImplementation(request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: wire };
        if (request.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) {
            const query = DaemonPluginUiArtifactBytesReadRequestSchema.parse(request.payload);
            expect(query.machineId).toBe(machineId);
            const graph = BUNDLED_PLUGIN_UI_APP_ARTIFACTS.find(row => row.pluginId === pluginId
                && row.digest === query.cacheIdentity.artifactDigest)?.artifactGraph;
            if (!graph) throw new Error('Requested bytes must belong to the actual fixture graph');
            return DaemonPluginUiArtifactBytesReadResponseSchema.parse({ ok: true, artifactFamily: 'reactNative',
                cacheIdentity: { artifactDigest: graph.digest }, artifact: { artifactKind: 'reactNativeBundle',
                    digest: graph.digest, format: 'plainJs', byteSize: packaged.bytes.byteLength },
                files: graph.files.map(file => ({ ...file, bytesBase64: encodeBase64(packaged.bytes) })) });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            expect(DaemonPluginActionSchemasReadRequestSchema.parse(request.payload)).toMatchObject({
                machineId, expectedOccurrenceId: 'provider-current', qualifiedActionId: `${providerId}/list`,
            });
            return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: { type: 'object', additionalProperties: false } });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            invocations.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload));
            return { ok: true, result: { rows: ['current Machine'] } };
        }
        throw new Error(`Unexpected Machine method ${request.method}`);
    });
    const page = inputs.pluginUiProjection.surfacePlacementsById[`surfacePlacement:${pluginId}:machine-page`];
    if (!page) throw new Error('Expected authored current Machine view');
    const screen = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
        <PluginSurfacePlacementHost placement={page} pluginUiProjection={globalProjection}
            machineId={machineId} serverId={lifetime.scope.serverId}
            platform="web" projectionInteractionEnabled />
    </AppShellPluginUiProjectionProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'account-page-nested-invoke' })).toHaveLength(1);
            expect(packaged.machineRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                payload: expect.objectContaining({ selection: 'mountedActions',
                    callers: [expect.objectContaining({ pluginId, occurrenceId: 'page-current', sourceCustody })] }),
            }));
            const action = readCurrentAppShellPluginUiProjection()?.actionsById[`${pluginId}/nested`];
            expect(action && resolvePluginUiClientActionRegistration({ action, platform: 'web' })).not.toBeNull();
        });
        const { PluginReactNativeSurface } = await import('@/components/plugins/reactNative/PluginReactNativeSurface');
        const surface = screen.tree.root.findByType(PluginReactNativeSurface).props.renderContext.surface;
        expect(surface.targetedContributions.points).toEqual([]);
        expect(Object.isFrozen(surface.targetedContributions.target)).toBe(true);
        expect(Object.isFrozen(surface.targetedContributions.points)).toBe(true);
        await act(async () => { await screen.tree.root.findByProps({ testID: 'account-page-nested-invoke' }).props.onPress(); });
        expect(JSON.parse(screen.tree.root.findByProps({ testID: 'account-page-result' }).props.children))
            .toEqual({ rows: ['current Machine'] });
        expect(invocations).toHaveLength(1);
        expect(invocations[0]).toMatchObject({ machineId, expectedContributorOccurrenceId: 'provider-current',
            qualifiedActionId: `${providerId}/list`, invocation: { kind: 'clientPluginAction',
                clientActionBinding: { pluginId, sourceCustody: { kind: 'bundled_first_party' } } } });
    } finally { await screen.unmount(); }
});

it('mounts the admitted Account source detail from the real Account page without a Machine', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_account_source_detail' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    packaged.machineRpc.mockClear();
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(1);
        });
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Personal Account detail');
        expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it.each(['plugin_availability_unavailable', 'plugin_availability_invalid_response'] as const)(
'retries failed Account availability from an open page through the shared unavailable action (%s)', async (code) => {
    let refusing = true;
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page',
        httpAnswers: {
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`]: {
                select: () => !refusing
                    ? { body: { availabilityCursor: 1, snapshots: [], releases: [], inventoryComplete: true } }
                    : code === 'plugin_availability_unavailable'
                        ? { status: 503, body: {} }
                        : { body: { availabilityCursor: 'invalid' } },
            },
        },
    });
    clearPluginAccountAvailabilityProjection();
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        const { t } = await import('@/text');
        const reason = t(code === 'plugin_availability_unavailable'
            ? 'pluginRuntime.transportUnavailable' : 'pluginRuntime.responseInvalid');
        await waitForHomeGovernance(() => {
            expect(screen.tree.root.findAllByProps({ reasonCode: code }).length).toBeGreaterThan(0);
            expect(screen.tree.root.findAll(node => node.props.children === reason).length).toBeGreaterThan(0);
            expect(screen.tree.root.findAllByProps({ testID: 'plugin-app-page-unavailable-action' })
                .some(node => typeof node.props.onPress === 'function')).toBe(true);
        });
        const action = screen.tree.root.findAllByProps({ testID: 'plugin-app-page-unavailable-action' })
            .find(node => typeof node.props.onPress === 'function')!;
        refusing = false;
        await act(async () => { action.props.onPress(); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
    } finally { await screen.unmount(); }
});

it.each(['plugin_availability_unavailable', 'plugin_availability_invalid_response'] as const)(
'preserves the acquisition refusal for a retained Machine page instead of reporting missing host methods (%s)', async (code) => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page',
        httpAnswers: {
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`]: {
                select: () => code === 'plugin_availability_unavailable'
                        ? { status: 503, body: {} }
                        : { body: { availabilityCursor: 'invalid' } },
            },
        },
    });
    const projection = normalizePluginInstalledUiDeclarations(BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!.entriesById);
    const placement = projection.surfacePlacementsById['surfacePlacement:happier.fixture:account-page']!;
    clearPluginAccountAvailabilityProjection();
    const screen = await renderWithAppProviders(<PluginSurfacePlacementHost placement={{ ...placement,
        hostSupplies: [], renderer: { ...placement.renderer, requiredHostMethods: ['executeAction', 'publishCurrentUiContext'] },
    }} pluginUiProjection={projection} machineId={null} serverId={null} platform="web" projectionInteractionEnabled={false} />);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.tree.root.findAllByProps({ reasonCode: code }).length, JSON.stringify(screen.tree.toJSON())).toBeGreaterThan(0);
        });
        expect(screen.tree.root.findAllByProps({ reasonCode: 'required_host_methods_unavailable' })).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'plugin-surface-unavailable-action' })
            .some(node => typeof node.props.onPress === 'function')).toBe(true);
    } finally { await screen.unmount(); }
});

it('recovers an already-open page as Account binding and Availability hydrate without remounting the route', async () => {
    clearPluginAccountAvailabilityProjection();
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <PluginAppPageScreen pluginId="happier.fixture" localId="account-page" subPath="" />
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(0);
        await act(async () => {
            await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
        });
        const scope = storage.getState().profileScope!;
        await act(async () => {
            replacePluginAccountAvailabilityProjection({ scope, snapshot: {
                availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
            } });
        });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
        await act(async () => {
            replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 2,
                materializations: [], snapshots: [], intentReads: [{ pluginId: 'happier.fixture', response: {
                    availabilityCursor: 2, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: 'happier.fixture', enabled: false, desiredVersion: null, revision: 'disabled',
                        offlineUiHosting: 'disabled', writableCollections: [] },
                } }] } });
        });
        expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(0);
        expect(screen.tree.root.findAllByProps({ testID: 'plugin-app-page-unavailable' }).length).toBeGreaterThan(0);
    } finally { await screen.unmount(); }
});

it('opens a private plugin Inbox notice through the existing admitted plugin page host', async () => {
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const notice = createAccountNoticeArtifactFixture({ ownerAccountId: scope.accountId,
        header: { source: { kind: 'plugin', pluginId: 'happier.fixture', itemId: 'review' }, page: { pageId: 'account-page' } },
    });
    account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture(notice, scope.accountId));
    const { InboxModelProvider } = await import('@/hooks/inbox/useInboxModel');
    const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
    const screen = await renderWithAppProviders(<AppPaneProvider><AppShellPluginUiProjectionProvider>
        <InboxModelProvider><InboxItemDetail focus={{ kind: 'notice', serverId: scope.serverId, id: notice.id }} onClose={() => {}} /></InboxModelProvider>
    </AppShellPluginUiProjectionProvider></AppPaneProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
        expect(screen.tree.root.findAllByProps({ testID: 'inbox.detail' })).toHaveLength(1);
    } finally { await screen.unmount(); }
});

it('admits a direct RN surface from its target Home while the active Account Home disables Plugin UI', async () => {
    await account.restore({ machines: [], features: createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: false, ui: { enabled: false, reactNativeBundles: { enabled: false }, hostedWeb: { enabled: false } },
    } } }), serverIdentityId: 'srv_bundled_account_page' });
    const targetServerId = await account.addHome({ name: 'Target Home', serverUrl: 'https://bundle-target-home.test',
        serverIdentityId: 'srv_bundle_target', accountId: 'target-account', active: false, features: enabledPluginFeatures });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const projection = normalizePluginInstalledUiDeclarations(BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!.entriesById);
    const placement = projection.surfacePlacementsById['surfacePlacement:happier.fixture:account-page']!;
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    // Model the direct projection producer through its real cache-custody seam;
    // no AppShell Account union or internal feature decision is substituted.
    const source = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    source.update({ projection, accountLifetime: lifetime, isCurrent: lifetime.isCurrent });
    packaged.machineRpc.mockClear();
    const screen = await renderWithAppProviders(<PluginSurfacePlacementHost placement={placement}
        pluginUiProjection={projection} machineId={null} serverId={targetServerId} platform="web"
        projectionInteractionEnabled />);
    try {
        await flushHookEffects();
        expect(screen.tree.root.findAllByProps({ reasonCode: 'feature_gate_disabled' })).toHaveLength(0);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
        expect(storage.getState().profileScope).toEqual(scope);
        expect(packaged.machineRpc).not.toHaveBeenCalled();
        await act(async () => { await account.publishFeatures(targetServerId, createRootLayoutFeaturesResponse({ features: { plugins: {
            enabled: false, ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } },
        } } })); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(0);
        });
    } finally { await screen.unmount(); source.dispose(); }
});

it.each(['bundledSource', 'materialization', 'retainedMetadata', 'automaticDevelopment'] as const)('mounts current app bytes from a retained bundled Machine renderer graph (%s)', async (shape) => {
    const machineId = 'bundled-renderer-machine';
    await account.restore({ machines: [createMachineFixture({ id: machineId })], features: enabledPluginFeatures,
        serverIdentityId: 'srv_bundled_renderer' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    const origin = PluginMachineExecutionOriginV1Schema.parse(shape === 'materialization'
        ? { serverIdentityId: 'srv_bundled_renderer', materializationRef: {
            machineId, pluginId: 'happier.pointless-fixture', materializationId: 'retained-install' } }
        : { serverIdentityId: 'srv_bundled_renderer', sourceRef: {
        machineId, pluginId: 'happier.pointless-fixture', sourceCustody: shape === 'automaticDevelopment'
            ? { kind: 'development', registeredRootId: 'retained-source-root' }
            : { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'retained-daemon-build' } },
    } });
    const current = normalizePluginInstalledUiDeclarations(BUNDLED_PLUGIN_UI_APP_DECLARATIONS[1]!.entriesById);
    const retainedDigest = `sha256:${'f'.repeat(64)}`;
    const projection = { ...current, generation: 2, installedPackagesById: {
        'happier.pointless-fixture': { id: 'happier.pointless-fixture', displayName: 'Fixture', version: '1.0.0', enabled: true,
            source: { kind: 'bundled' as const }, declaresContributionPoints: false,
            sourceCustody: 'sourceRef' in origin ? origin.sourceRef.sourceCustody
                : { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'retained-daemon-build' } },
            occurrenceId: 'retained-machine-occurrence', executionOrigin: origin },
    }, reactNativeBundlesById: Object.fromEntries(
        Object.entries(current.reactNativeBundlesById).map(([id, entry]) => [id, { ...entry,
            artifactSelectionOwner: shape === 'retainedMetadata' ? undefined : 'daemonProjection',
            generatedOwnerKind: shape === 'retainedMetadata' ? undefined : entry.generatedOwnerKind,
            occurrenceId: 'retained-machine-occurrence', executionOrigin: origin,
            artifactGraph: { ...PluginUiArtifactsManifestEntryV2Schema.parse(entry.artifactGraph), digest: retainedDigest },
            runtime: { state: 'loadable', decision: { state: 'load', reason: 'compatible', diagnostics: [] },
                loadPolicy: { source: 'installedArtifact' }, cacheKey: retainedDigest, cacheIdentity: { artifactDigest: retainedDigest } },
        }])) };
    const placement = { ...current.surfacePlacementsById['surfacePlacement:happier.pointless-fixture:machine-page']!,
        occurrenceId: 'retained-machine-occurrence', executionOrigin: origin };
    const source = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    source.update({ projection, accountLifetime: lifetime, isCurrent: lifetime.isCurrent });
    const screen = await renderWithAppProviders(<PluginSurfacePlacementHost placement={placement}
        pluginUiProjection={projection} machineId={machineId} serverId={lifetime.scope.serverId} platform="web"
        projectionInteractionEnabled />);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
    } finally { await screen.unmount(); source.dispose(); }
});

it('renders a cold bundled Account page with shared state across navigation chrome changes and no daemon calls', async () => {
    const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { resolvePluginPageLaunchAuthorities } = await import('@/components/plugins/pages/pluginPageNavigation');
    const { resolvePluginPages } = await import('@/components/plugins/pages/pluginPages');
    await account.restore({ machines: [], features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
    const credentials = await TokenStorage.getCredentials();
    packaged.machineRpc.mockClear();
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    function Page() {
        const shell = useAppShellPluginUiProjection(value => value);
        const placement = shell.pluginUiProjection?.surfacePlacementsById['surfacePlacement:happier.fixture:account-page'];
        return placement ? <PluginSurfacePlacementHost placement={{ ...placement,
            renderer: { ...placement.renderer, requiredHostMethods: ['executeAction', 'publishCurrentUiContext'] },
        }} pluginUiProjection={shell.pluginUiProjection}
            machineId={null} serverId={null} platform="web" projectionInteractionEnabled={shell.interactionEnabled} /> : null;
    }
    const renderPage = (showsBack: boolean) => <NavigationTitleChromeProvider showsTitle={showsBack} showsBack={showsBack}>
        <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><AppShellPluginUiProjectionProvider>
                <CurrentUiContextProvider><Page /></CurrentUiContextProvider>
            </AppShellPluginUiProjectionProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>
    </NavigationTitleChromeProvider>;
    const reactErrors = vi.spyOn(console, 'error');
    const screen = await renderWithAppProviders(renderPage(false));
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-shared-scope-ready' })).toHaveLength(1);
        });
        const admission = (await import('./projection')).readPluginAccountAvailability(scope).readCurrentAccountExecution('happier.fixture');
        expect(admission.kind).toBe('available');
        expect(screen.tree.root.findByType(PluginSurfacePlacementHost).props.placement.occurrenceId)
            .toBe(admission.kind === 'available' ? admission.custodyId : undefined);
        // Producer -> consumer contract: the real bundled Account projection
        // that this physical renderer admitted must also admit page ingress.
        // A Machine supply is not the Account renderer's launch identity.
        const projection = readCurrentAppShellPluginUiProjection();
        const placement = projection?.surfacePlacementsById['surfacePlacement:happier.fixture:account-page'];
        if (!placement) throw new Error('Expected published bundled Account page');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        const launchAuthorities = resolvePluginPageLaunchAuthorities({
            pages: resolvePluginPages({ target: { kind: 'app' }, placements: [placement] }), accountLifetime,
        });
        expect(launchAuthorities.get('plugin:happier.fixture:account-page')).toMatchObject({
            serverId: scope.serverId, machineId: null, accountLifetime,
            occurrenceId: admission.kind === 'available' ? admission.custodyId : undefined,
            executionOrigin: null,
        });
        const mountedContent = screen.tree.root.findByProps({ testID: 'host-bundled-shared-scope-ready' });
        for (const showsBack of [true, false]) {
            await expect(screen.update(renderPage(showsBack))).resolves.toBeUndefined();
            expect(screen.tree.root.findByProps({ testID: 'host-bundled-shared-scope-ready' })).toBe(mountedContent);
        }
        expect(reactErrors.mock.calls.filter(args => args.some(value => typeof value === 'string'
            && /change in the order of Hooks|Rendered (?:more|fewer) hooks|Should have a queue/i.test(value)))).toEqual([]);
        expect(packaged.machineRpc).not.toHaveBeenCalled();
        await act(async () => {
            await account.publishMachines(account.serverId, [createMachineFixture({ id: 'machine-asleep', active: false, activeAt: 0 })]);
            const declared = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!.entriesById;
            const materialization = PluginMachineMaterializationV1Schema.parse({
                pluginId: 'happier.fixture', version: '1.0.0', machineId: 'machine-asleep', serverIdentityId: 'srv_bundled_account_page',
                materializationId: 'bundled-install', sourceClass: 'bundledFirstParty', portableRelease: false,
                enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [], declaredUiEntries: declared,
            });
            replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 2, intentReads: [],
                materializations: [materialization], snapshots: [{ serverIdentityId: materialization.serverIdentityId,
                    machineId: materialization.machineId, materializations: [materialization] }] } });
        });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(1);
        });
        expect(packaged.machineRpc).not.toHaveBeenCalled();
        await act(async () => {
            await account.publishFeatures(account.serverId, createRootLayoutFeaturesResponse({ features: { plugins: {
                enabled: false,
                ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } },
            } } }));
        });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(0);
        });
        await act(async () => { await account.publishFeatures(account.serverId, enabledPluginFeatures); });
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(1);
        });
        await act(async () => {
            replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 2,
                materializations: [], snapshots: [], intentReads: [{ pluginId: 'happier.fixture', response: {
                    availabilityCursor: 2, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: 'happier.fixture', enabled: false, desiredVersion: null, revision: 'disabled',
                        offlineUiHosting: 'disabled', writableCollections: [] },
                } }] } });
        });
        expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' })).toHaveLength(0);
        expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it('keeps the Account page usable when its optional contribution points belong to an unavailable Machine', async () => {
    const machineId = 'machine-asleep';
    await account.restore({ machines: [createMachineFixture({ id: machineId, active: false, activeAt: 0 })],
        features: enabledPluginFeatures, serverIdentityId: 'srv_bundled_account_page' });
    const scope = storage.getState().profileScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
    } });
    // The same canonical wire normalizer and union used by the shell retain
    // the daemon's point declaration. Neither grants executable authority.
    const sourceCustody = { kind: 'development' as const, registeredRootId: 'fixture-source' };
    const executionOrigin = { serverIdentityId: 'srv_bundled_account_page',
        sourceRef: { machineId, pluginId: 'happier.fixture', sourceCustody } };
    const runtime = normalizePluginUiProjection({ v: 2, generation: 1, agentsById: {}, actionsById: {},
        resourcesById: {}, settingsById: {}, diagnostics: [],
        installedPackagesById: { 'happier.fixture': { id: 'happier.fixture', displayName: 'Fixture', version: '1.0.0',
            enabled: true, source: { kind: 'localPath', locator: 'fixture-source' }, occurrenceId: 'fixture-occurrence',
            sourceCustody, executionOrigin,
            declaresContributionPoints: true } },
        familiesById: { pluginUi: { family: 'pluginUi',
            entriesById: Object.fromEntries(Object.entries(BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!.entriesById)
                .map(([id, entry]) => [id, { ...entry, occurrenceId: 'fixture-occurrence', executionOrigin }])) } },
    });
    const offline = unionPluginUiProjections([{ machineId, serverId: account.serverId,
        serverIdentityId: 'srv_bundled_account_page', projection: runtime, phase: 'retainedOffline', interactionEnabled: false }]);
    function Page() {
        const shell = useAppShellPluginUiProjection(value => value);
        const projection = mergeInstalledPluginUiProjections(shell.pluginUiProjection ? [shell.pluginUiProjection] : [], offline.pluginUiProjection);
        const placement = projection?.surfacePlacementsById['surfacePlacement:happier.fixture:account-page'];
        if (placement) expect(projection?.installedPackagesById['happier.fixture']?.declaresContributionPoints).toBe(true);
        return placement ? <PluginSurfacePlacementHost placement={placement} pluginUiProjection={projection}
            machineId={null} serverId={null} platform="web" projectionInteractionEnabled /> : null;
    }
    const screen = await renderWithAppProviders(<AppShellPluginUiProjectionProvider><Page /></AppShellPluginUiProjectionProvider>);
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.tree.root.findAllByProps({ testID: 'host-bundled-account-page' }), JSON.stringify(screen.tree.toJSON())).toHaveLength(1);
        });
        expect(screen.tree.root.findAllByProps({ 'data-plugin-interaction-state': 'enabled' }).length).toBeGreaterThan(0);
        expect(screen.tree.root.findAllByProps({ 'data-plugin-interaction-state': 'offline-snapshot' })).toHaveLength(0);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            const action = readCurrentAppShellPluginUiProjection()?.actionsById['happier.fixture/read'];
            expect(action && resolvePluginUiClientActionRegistration({ action, platform: resolvePluginUiClientExecutablePlatform() })).not.toBeNull();
        });
        packaged.machineRpc.mockClear();
        await act(async () => { await screen.tree.root.findByProps({ testID: 'account-page-invoke' }).props.onPress(); });
        expect(JSON.parse(screen.tree.root.findByProps({ testID: 'account-page-result' }).props.children))
            .toEqual({ surface: 'ui', caller: 'plugin' });
        expect(packaged.machineRpc).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it('opens an installed Review page and its daemon document on the addressed Home with another Account focused', async () => {
    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
    const { artifactViewRoute } = await import('@/components/artifacts/artifactBrowserModel');
    const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
    const { createPluginContributionIdentity } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { createStablePluginDeclarativeModel, projectPluginUiPresentationEntriesV1 } =
        await import('@happier-dev/protocol/plugins/contributions/ui');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { PluginProjectionV2Schema, DaemonPluginUiDeclaredResourceReadRequestSchema, DaemonPluginUiResourceReadResponseSchema } =
        await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarativeDocument');
    const { computePluginUiArtifactSha256DigestV1 } = await import('@happier-dev/protocol/plugins/ui');
    const { encodeBase64 } = await import('@/encryption/base64');
    const machineId = 'review-machine';
    const homeIdentity = 'srv_contextual_review';
    const accountId = 'review-owner';
    const pluginId = 'acme.review-overlay';
    const localId = 'overview';
    const resourceId = 'overview-document';
    const reviewId = 'addressed-review';
    const inaccessibleId = 'another-person-review';
    const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now() });
    await account.restore({ accountId: 'focused-person', machines: [], features: enabledPluginFeatures,
        serverIdentityId: 'srv_review_focused' });
    const serverId = await account.addHome({ name: 'Addressed reviews', serverUrl: 'https://addressed-reviews.test',
        accountId, serverIdentityId: homeIdentity, active: false, features: enabledPluginFeatures, machines: [machine] });
    const custody = { kind: 'development' as const, registeredRootId: 'review-overlay-source' };
    const origin = { serverIdentityId: homeIdentity, sourceRef: { machineId, pluginId, sourceCustody: custody } };
    const occurrenceId = 'review-overlay-installation';
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0',
        displayName: 'Review overlay', runtime: { apiVersion: 1 }, contributes: {
            resources: [{ id: resourceId, source: 'dynamic', kind: 'config', scope: 'surface',
                contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1, maxBytes: 512 * 1024, execution: { target: 'daemon' } }],
            ui: { views: [{ id: localId, title: 'Review overview', container: 'appPage',
                target: { kind: 'app', context: 'review' }, renderer: localId }],
            renderers: [{ id: localId, kind: 'declarative', root: { kind: 'text', text: 'Static fallback' },
                documentSource: { kind: 'resource', resourceId } }] },
        } });
    const declaredUiEntries = projectPluginPortableUiDeclarationsV1(manifest, [], occurrenceId);
    const materialization = PluginMachineMaterializationV1Schema.parse({ pluginId, version: manifest.version, machineId,
        serverIdentityId: homeIdentity, materializationId: occurrenceId, sourceClass: 'localPath', portableRelease: false,
        enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [], declaredManifest: manifest, declaredUiEntries });
    account.home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [], nextCursor: null },
    });
    account.home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, inventoryComplete: true, releases: [],
            snapshots: [{ serverIdentityId: homeIdentity, machineId, materializations: [materialization] }] },
    });
    // The Home publishes portable declarations. The live daemon projects the
    // selected occurrence's Resource capability after registering its handler.
    const ui = manifest.contributes.ui;
    const renderer = ui.renderers[0]!;
    const toContribution = <T extends Readonly<{ id: string }>>(definition: T) => ({
        pluginId, pluginVersion: manifest.version, definition,
        identity: createPluginContributionIdentity({ pluginId, localId: definition.id }),
    });
    const views = ui.views.map(toContribution);
    const runtimeEntries: Record<string, import('@happier-dev/protocol/plugins/contributions/ui').PluginUiProjectedEntryCandidate> = {};
    projectPluginUiPresentationEntriesV1({
        registry: { uiRenderersV2: ui.renderers.map(toContribution), uiViewsV2: views },
        entriesById: runtimeEntries,
        modelsByRendererKey: { [`${pluginId}\0${renderer.id}`]: createStablePluginDeclarativeModel({
            pluginId, occurrenceId, renderer, settings: [], actions: [], destinations: views.map(view => view.identity),
        }) },
        resourceCapabilityForPlugin: id => ({ readable: id === pluginId, dynamic: id === pluginId }),
    });
    const wire = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: manifest.displayName, version: manifest.version,
            enabled: true, source: { kind: 'localPath', locator: custody.registeredRootId }, occurrenceId, executionOrigin: origin,
            sourceCustody: custody, declaresContributionPoints: false } },
        resourcesById: { [`${pluginId}/${resourceId}`]: {
            id: resourceId, pluginId, occurrenceId, executionOrigin: origin, resourceKind: 'config',
            scope: 'surface', contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1, execution: { target: 'daemon' },
        } },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(
            Object.entries(runtimeEntries).map(([id, entry]) => [id, { ...entry, occurrenceId, executionOrigin: origin }])) } },
    });
    const data = 'Daemon document from the addressed Review Home';
    const resourceReads: Array<{ machineId: string; serverId: string | null; context: unknown }> = [];
    packaged.machineRpc.mockImplementation(request => {
        if (request.machineId !== machineId || !areServerProfileIdentifiersEquivalent(request.serverId, serverId)) return undefined;
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: wire };
        }
        if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) return undefined;
        const payload = DaemonPluginUiDeclaredResourceReadRequestSchema.parse(request.payload);
        resourceReads.push({ machineId: request.machineId, serverId: request.serverId ?? null, context: payload.context });
        const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, root: { kind: 'text', text: data } }));
        return DaemonPluginUiResourceReadResponseSchema.parse({
            ok: true, resource: payload.resource, kind: 'config', contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
            digest: computePluginUiArtifactSha256DigestV1(bytes), bytesBase64: encodeBase64(bytes),
        });
    });
    const body = JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] });
    for (const [id, owner] of [[reviewId, accountId], [inaccessibleId, 'another-person']] as const) {
        account.home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({ id, sourceServerId: serverId,
            title: id, isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId: id, title: id }, body,
            ownerAccountId: owner, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, owner));
    }
    account.home.answer(serverId, '/v1/reviews/comments', { body: { items: [], cursor: null } });
    account.home.answer(serverId, '/v1/reviews/get', { body: { review: { reviewId, projectSourceId: null, workflowId: null,
        subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
        createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1,
        reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } } });
    const navigation = { push: vi.fn<(href: import('expo-router').Href) => void>(), replace: () => {}, back: () => {} };
    const render = (href: string) => {
        const url = new URL(href, 'https://app.test');
        const id = url.pathname.split('/').at(-1)!;
        return <AppPaneProvider><AppShellPluginUiProjectionProvider>
            <DestinationInstanceContext.Provider value={{ tabId: 'review', pathname: '/artifacts/[id]', focused: true, visible: true,
                isFocused: () => true, navigation, ref: { kind: 'route', params: { id, ...Object.fromEntries(url.searchParams) } } }}>
                <ArtifactDetailScreen key={id} />
            </DestinationInstanceContext.Provider>
        </AppShellPluginUiProjectionProvider></AppPaneProvider>;
    };
    const screen = await renderScreen(render(artifactViewRoute(reviewId, { serverId })));
    const menuAction = () => screen.findAll(node => Array.isArray(node.props.menu)).flatMap(node =>
        node.props.menu as Array<{ id: string; disabled?: boolean; onSelect(): void }>).find(item => item.id === `plugin:${pluginId}:${localId}`);
    try {
        await waitForHomeGovernance(() => expect(menuAction()?.disabled).toBe(false));
        expect(storage.getState().profileScope?.accountId).toBe('focused-person');
        await act(async () => menuAction()?.onSelect());
        const href = String(navigation.push.mock.lastCall?.[0]);
        expect(areServerProfileIdentifiersEquivalent(new URL(href, 'https://app.test').searchParams.get('serverId'), serverId)).toBe(true);
        await screen.update(render(href));
        await waitForHomeGovernance(() => expect(screen.getTextContent(), JSON.stringify({
            diagnostics: screen.findAll(node => typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode),
            rpcMethods: packaged.machineRpc.mock.calls.map(([request]) => request.method),
        })).toContain(data));
        expect(resourceReads).not.toHaveLength(0);
        for (const read of resourceReads) {
            expect(areServerProfileIdentifiersEquivalent(read.serverId, serverId)).toBe(true);
            expect(read).toMatchObject({ machineId, context: { kind: 'surface', review: { kind: 'page', reviewId } } });
        }
        const admittedReads = resourceReads.length;
        await screen.update(render(`${artifactViewRoute(inaccessibleId, { serverId })}&pluginId=${pluginId}&localId=${localId}`));
        await waitForHomeGovernance(() => expect(account.home.requests.some(request => request.serverId === serverId && (request.path === `/v1/artifacts/${inaccessibleId}`
            || (request.path === '/v1/artifacts/read' && JSON.stringify(request.input).includes(inaccessibleId))))).toBe(true));
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:notFound')).toBeTruthy());
        expect(screen.getTextContent()).not.toContain(data);
        expect(resourceReads).toHaveLength(admittedReads);
    } finally { await screen.unmount(); }
});

it('presents a finding and its reviewer options with the plugins of the Review’s own Home, not of the focused one', async () => {
    const { ReviewFindingPluginContent, ReviewEngineOptionsPluginContent } = await import('@/components/reviews/plugins/ReviewPluginContent');
    const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
    const { createPluginContributionIdentity } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { createStablePluginDeclarativeModel, projectPluginUiPresentationEntriesV1 } =
        await import('@happier-dev/protocol/plugins/contributions/ui');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const installed = (home: string, serverIdentityId: string) => {
        const pluginId = `acme.${home}-evidence`;
        const machineId = `${home}-evidence-machine`;
        const occurrenceId = `${home}-evidence-installation`;
        const custody = { kind: 'development' as const, registeredRootId: `${home}-evidence-source` };
        const origin = { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody: custody } };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0',
            displayName: `${home} evidence`, runtime: { apiVersion: 1 }, contributes: { ui: {
                views: [{ id: 'finding', title: 'Evidence', container: 'reviewFinding', target: { kind: 'app' }, renderer: 'finding' },
                    { id: 'options', title: 'Options', container: 'reviewEngineOptions', target: { kind: 'app' }, renderer: 'options' }],
                renderers: ['finding', 'options'].map(id => ({ id, kind: 'declarative', root: { kind: 'text', text: `${home} ${id}` } })),
            } } });
        const toContribution = <T extends Readonly<{ id: string }>>(definition: T) => ({ pluginId, pluginVersion: manifest.version, definition,
            identity: createPluginContributionIdentity({ pluginId, localId: definition.id }) });
        const { views, renderers } = manifest.contributes.ui;
        const entries: Record<string, import('@happier-dev/protocol/plugins/contributions/ui').PluginUiProjectedEntryCandidate> = {};
        projectPluginUiPresentationEntriesV1({
            registry: { uiRenderersV2: renderers.map(toContribution), uiViewsV2: views.map(toContribution) }, entriesById: entries,
            modelsByRendererKey: Object.fromEntries(renderers.map(renderer => [`${pluginId}\0${renderer.id}`, createStablePluginDeclarativeModel({
                pluginId, occurrenceId, renderer, settings: [], actions: [], destinations: [] })])),
        });
        const materialization = PluginMachineMaterializationV1Schema.parse({ pluginId, version: manifest.version, machineId,
            serverIdentityId, materializationId: occurrenceId, sourceClass: 'localPath', portableRelease: false, enabled: true,
            trustState: 'trusted', observedAt: 1, uiArtifacts: [], declaredManifest: manifest,
            declaredUiEntries: projectPluginPortableUiDeclarationsV1(manifest, [], occurrenceId) });
        const wire = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: manifest.displayName, version: manifest.version, enabled: true,
                source: { kind: 'localPath', locator: custody.registeredRootId }, occurrenceId, executionOrigin: origin,
                sourceCustody: custody, declaresContributionPoints: false } },
            familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(Object.entries(entries).map(([id, entry]) =>
                [id, { ...entry, occurrenceId, executionOrigin: origin }])) } } });
        const answer = (serverId: string) => {
            account.home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
                body: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [], nextCursor: null } });
            account.home.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
                body: { availabilityCursor: 1, inventoryComplete: true, releases: [],
                    snapshots: [{ serverIdentityId, machineId, materializations: [materialization] }] } });
        };
        return { pluginId, machineId, serverIdentityId, wire, answer, machine: createMachineFixture({ id: machineId, active: true, activeAt: Date.now() }) };
    };
    const focused = installed('focused', 'srv_focused_evidence');
    const review = installed('review', 'srv_review_evidence');
    const { serverId: focusedServerId } = await account.restore({ accountId: 'focused-reader', machines: [focused.machine],
        features: enabledPluginFeatures, serverIdentityId: focused.serverIdentityId });
    const reviewServerId = await account.addHome({ name: 'Evidence reviews', serverUrl: 'https://evidence-reviews.test',
        accountId: 'evidence-owner', serverIdentityId: review.serverIdentityId, active: false,
        features: enabledPluginFeatures, machines: [review.machine] });
    focused.answer(focusedServerId);
    review.answer(reviewServerId);
    packaged.machineRpc.mockImplementation(request => {
        const home = areServerProfileIdentifiersEquivalent(request.serverId, reviewServerId) ? review : focused;
        return request.machineId === home.machineId && request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { protocolVersion: 1, projection: home.wire } : undefined;
    });
    const extensions = { [focused.pluginId]: { note: 'one' }, [review.pluginId]: { note: 'two' } };
    const render = (serverId: string) => <AppPaneProvider><AppShellPluginUiProjectionProvider>
        <ReviewFindingPluginContent key={serverId} reviewId="review" commentId="finding" serverId={serverId} extensions={extensions} />
        {[focused, review].map(home => <ReviewEngineOptionsPluginContent key={`${serverId}:${home.pluginId}`} pluginId={home.pluginId}
            engineId={`${home.pluginId}:engine`} profileId="profile" options={{}} serverId={serverId} />)}
    </AppShellPluginUiProjectionProvider></AppPaneProvider>;
    const screen = await renderScreen(render(focusedServerId));
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('focused finding'));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('focused options'));
        expect(screen.getTextContent()).not.toContain('review finding');
        await screen.update(render(reviewServerId));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('review finding'));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('review options'));
        expect(screen.getTextContent()).not.toContain('focused finding');
        expect(screen.getTextContent()).not.toContain('focused options');
        // What the other tool noted stays one press away: nothing on this Home presents it.
        expect(screen.findByTestId(`review-finding-extension-fallback:${focused.pluginId}`)).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('refreshes the addressed Home census after a plugin change while its Machine inventory is incomplete', async () => {
    const { readPluginAccountAvailability, usePluginAccountUiProjectionInputs } = await import('./projection');
    const { readCurrentServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes/pluginDomain');
    const accountId = 'census-owner';
    const serverIdentityId = 'srv_incomplete_census';
    const machineId = 'reported-machine';
    const pendingMachineId = 'pending-machine';
    await account.restore({ accountId: 'other-focused-account', machines: [], features: enabledPluginFeatures });
    const serverId = await account.addHome({ name: 'Addressed census', serverUrl: 'https://addressed-census.test',
        accountId, serverIdentityId, features: enabledPluginFeatures,
        machines: [createMachineFixture({ id: machineId }), createMachineFixture({ id: pendingMachineId })] });
    const materialsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
    const intentsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
    const materialsRequests = () => account.home.requests.filter(request => request.serverId === serverId
        && request.method === 'POST'
        && new URL(request.path, 'https://addressed-census.test').pathname === materialsPath);
    account.home.answer(serverId, `POST ${intentsPath}`, {
        body: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [], nextCursor: null },
    });
    const snapshot = (id: string) => ({ serverIdentityId, machineId: id, materializations: [] });
    account.home.answer(serverId, `POST ${materialsPath}`, { body: {
        availabilityCursor: 1, inventoryComplete: false, releases: [], snapshots: [snapshot(machineId)],
    } });
    function AddressedCensus() {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        usePluginAccountUiProjectionInputs(binding?.scope ?? null, { addressedCensus: true });
        return null;
    }
    const screen = await renderWithAppProviders(<AddressedCensus />);
    try {
        let scope = readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope;
        await waitForHomeGovernance(() => {
            scope = readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope;
            expect(scope?.accountId).toBe(accountId);
        });
        const reported = () => scope && readPluginAccountAvailability(scope).readUiProjectionInputs()?.reportedMachines
            ?.map(machine => machine.machineId);
        await waitForHomeGovernance(() => expect(reported()).toEqual([machineId]));
        expect(storage.getState().profileScope?.accountId).toBe('other-focused-account');
        const before = materialsRequests().length;
        account.home.answer(serverId, `POST ${materialsPath}`, { body: {
            availabilityCursor: 2, inventoryComplete: true, releases: [],
            snapshots: [snapshot(machineId), snapshot(pendingMachineId)],
        } });
        const changedPlugin = buildPluginDomainAccountChangeEntityId({
            pluginDomain: 'availability', pluginId: 'acme.changed-plugin',
        });
        await act(async () => publishHomeAccountChange(serverId, [changedPlugin], {
            source: 'socket', changeKinds: ['pluginDomain'],
        }));
        await waitForHomeGovernance(() => expect(materialsRequests().length).toBeGreaterThan(before));
        const firstRefresh = PluginAvailabilityMaterializationsReadActionInputV1Schema.parse(materialsRequests()[before]?.input);
        expect(firstRefresh.pluginIds).toBeUndefined();
        await waitForHomeGovernance(() => expect(reported()).toEqual(expect.arrayContaining([machineId, pendingMachineId])));
    } finally { await screen.unmount(); }
});

it('binds a portable Account page press to the chosen installed Machine occurrence', async () => {
    const { PluginSettingsPageHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { createPluginContributionIdentity } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { createStablePluginDeclarativeModel, projectPluginUiPresentationEntriesV1 } =
        await import('@happier-dev/protocol/plugins/contributions/ui');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { PluginProjectionV2Schema, DaemonPluginActionSchemasReadResponseSchema,
        DaemonPluginUiTargetedContributionsReadRequestSchema, DaemonPluginUiTargetedContributionsReadResponseSchema } =
        await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { DaemonPluginStructuredMessageActionExecuteRequestSchema } = await import('@happier-dev/protocol/plugins/actions/daemonInvocationV1');
    const { persistMachineAdministrationTargetSelection, pluginRunOnSelectionKey } =
        await import('@/sync/domains/machines/administration/selectionPreferences');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
    const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
    const pluginId = 'acme.portable-press';
    const actionId = `${pluginId}/run`;
    const serverIdentityId = 'srv_portable_press';
    const chosen = 'portable-chosen';
    const other = 'portable-other';
    const missing = 'portable-missing';
    const offline = 'portable-offline';
    const readOnly = 'portable-read-only';
    const archiveDigestSha256 = `sha256:${'d'.repeat(64)}`;
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Portable press',
        runtime: { apiVersion: 1 }, contributes: {
            actions: [{ id: 'run', title: 'Run', scopes: ['global'], surfaces: ['ui'],
                placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' } }],
            ui: {
                settingsPages: [{ id: 'page', title: 'Portable press', group: { kind: 'host', id: 'general' }, renderer: 'press-panel' }],
                renderers: [{ id: 'press-panel', kind: 'declarative', root: { kind: 'stack', children: [
                    { kind: 'action', action: 'run', label: 'Run on chosen Machine', input: {} },
                ] } }],
            },
        },
    });
    const release = {
        ref: { pluginId, version: manifest.version }, normalizedManifest: manifest, archiveDigestSha256, uiSlots: [],
        collectionContracts: [], packageAssetArchive: { archiveDigestSha256, resources: [] },
    };
    const installed = (machineId: string) => {
        const occurrenceId = `${machineId}-installed`;
        const sourceCustody = { kind: 'managed' as const, immutableGenerationId: occurrenceId, installSource: 'archive' as const };
        const executionOrigin = { serverIdentityId, materializationRef: { machineId, pluginId, materializationId: occurrenceId } };
        const { renderers, settingsPages } = manifest.contributes.ui;
        const toContribution = <T extends Readonly<{ id: string }>>(definition: T) => ({
            pluginId, pluginVersion: manifest.version, definition,
            identity: createPluginContributionIdentity({ pluginId, localId: definition.id }),
        });
        const entries: Record<string, import('@happier-dev/protocol/plugins/contributions/ui').PluginUiProjectedEntryCandidate> = {};
        projectPluginUiPresentationEntriesV1({
            registry: { uiRenderersV2: renderers.map(toContribution), uiSettingsPagesV2: settingsPages.map(toContribution) },
            entriesById: entries,
            modelsByRendererKey: Object.fromEntries(renderers.map(renderer => [`${pluginId}\0${renderer.id}`, createStablePluginDeclarativeModel({
                pluginId, occurrenceId, renderer, settings: [], destinations: settingsPages.map(page => toContribution(page).identity),
                actions: [createPluginContributionIdentity({ pluginId, localId: 'run' })],
                actionPresentations: [{ identity: createPluginContributionIdentity({ pluginId, localId: 'run' }), title: 'Run' }],
                availability: { visible: true, enabledActions: { [actionId]: true } },
            })])),
        });
        return {
            occurrenceId, sourceCustody,
            materialization: PluginMachineMaterializationV1Schema.parse({
                pluginId, machineId, serverIdentityId, version: manifest.version, materializationId: occurrenceId,
                sourceClass: 'versionedArchive', portableRelease: true, archiveDigestSha256,
                enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [],
            }),
            wire: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { [pluginId]: {
                    id: pluginId, displayName: manifest.displayName, version: manifest.version, enabled: true,
                    source: { kind: 'archive', locator: machineId }, occurrenceId, sourceCustody, executionOrigin,
                    declaresContributionPoints: false, declaresDaemonActions: true,
                } },
                actionsById: { [actionId]: {
                    id: 'run', pluginId, occurrenceId, executionOrigin, title: 'Run',
                    scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                    execution: { target: 'daemon' }, available: true,
                } },
                familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(
                    Object.entries(entries).map(([id, entry]) =>
                        [id, { ...entry, occurrenceId, executionOrigin }]),
                ) } },
            }),
        };
    };
    const installations = new Map([chosen, other, offline, readOnly].map(id => [id, installed(id)]));
    const a = installations.get(chosen)!;
    const materializations = Array.from(installations.values(), entry => entry.materialization);
    await account.restore({ serverIdentityId, currentAccount: true, features: enabledPluginFeatures,
        machines: [chosen, other, missing, offline, readOnly].map(id => createMachineFixture({
            id, active: id !== offline, activeAt: id === offline ? 0 : Date.now(),
            ...(id === readOnly ? { isShared: true, access: {
                role: 'use', accessState: 'ready', resourceMode: 'plain',
                custodian: { accountId: 'other-person', displayName: 'Other person' },
            } } : {}),
        })) });
    const { profileScope, settingsScope } = storage.getState();
    const snapshot = {
        availabilityCursor: 1, inventoryComplete: true, releases: [release], materializations,
        snapshots: materializations.map(materialization => ({
            machineId: materialization.machineId, serverIdentityId, materializations: [materialization],
        })),
        intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 1, hostingCapability: { enabled: false }, release,
            packageAssets: [], uiArtifacts: [],
            intent: { pluginId, enabled: true, desiredVersion: manifest.version, revision: 'selected',
                offlineUiHosting: 'disabled', writableCollections: [] },
        }) }],
    };
    clearPluginAccountAvailabilityProjection();
    replacePluginAccountAvailabilityProjection({ scope: profileScope!, snapshot });
    account.home.answer(profileScope!.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [pluginId], intentReads: snapshot.intentReads, failedPluginIds: [], nextCursor: null },
    });
    account.home.answer(profileScope!.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, inventoryComplete: true, releases: snapshot.releases, snapshots: snapshot.snapshots },
    });
    const choose = (machineId: string) => persistMachineAdministrationTargetSelection({
        selectionKey: pluginRunOnSelectionKey(pluginId), target: { machineId, serverIdentityId }, expectedSettingsScope: settingsScope!,
    });
    expect(choose(chosen)).toBe(true);
    const invocations: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse>[] = [];
    packaged.machineRpc.mockImplementation(request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const projection = installations.get(request.machineId)?.wire ?? PluginProjectionV2Schema.parse({ v: 2, generation: 1 });
            return { protocolVersion: 1, projection };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
            const query = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
            const source = installations.get(request.machineId);
            if (query.readMode === 'sourceDeclarations') {
                return DaemonPluginUiTargetedContributionsReadResponseSchema.parse({
                    status: 'sourceDeclarations', pluginId, sourceDeclarations: [],
                });
            }
            if (!source) return { status: 'unavailable', code: 'plugin_not_installed' };
            return DaemonPluginUiTargetedContributionsReadResponseSchema.parse({
                status: 'current', targetedSurfaceMounts: [],
                targetedContributions: { target: { pluginId, occurrenceId: source.occurrenceId, sourceCustody: source.sourceCustody }, points: [] },
            });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: { type: 'object' } });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            invocations.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload));
            return { ok: true, result: null };
        }
        return undefined;
    });
    const placementId = `settingsPage:${pluginId}:page`;
    const declared = projectPluginPortableUiDeclarationsV1(manifest);
    const normalized = normalizePluginInstalledUiDeclarations(declared);
    expect(normalized.settingsPagesById[placementId], JSON.stringify(declared[placementId])).toBeDefined();
    const reader = readPluginAccountAvailability(profileScope!);
    expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available', release: { ref: { pluginId } } });
    const projection = reader.readAccountUiProjection();
    const placement = projection?.settingsPagesById[placementId];
    expect(placement, JSON.stringify({
        installed: Object.keys(projection?.installedPackagesById ?? {}),
        settings: Object.keys(projection?.settingsPagesById ?? {}),
        unknown: Object.keys(projection?.unknownEntriesById ?? {}),
    })).toMatchObject({ hostAccountOrigin: { sourceCustody: { kind: 'account_release' } },
        renderer: { kind: 'declarative', model: { root: { children: [{ enabled: false }] } } } });
    expect(placement?.renderer?.kind === 'declarative' ? placement.renderer.model : null).not.toHaveProperty('occurrenceId');
    function Page() {
        const shell = useAppShellPluginUiProjection(value => value);
        const page = shell.pluginUiProjection?.settingsPagesById[placementId];
        return page ? <PluginSettingsPageHost page={page} pluginUiProjection={shell.pluginUiProjection}
            machineId={shell.machineId} serverId={shell.serverId} platform="web"
            projectionInteractionEnabled={shell.phase === 'current' && shell.interactionEnabled} /> : null;
    }
    const screen = await renderWithAppProviders(<AppShellPluginUiProjectionProvider>
        <PluginSurfaceFocusEligibilityProvider active><Page /></PluginSurfaceFocusEligibilityProvider>
    </AppShellPluginUiProjectionProvider>);
    const button = () => screen.tree.root.findAll(node => typeof node.props.onPress === 'function'
        && String(node.props.testID).startsWith('plugin-declarative-action:'))[0];
    const recovery = () => screen.tree.root.findAll(node => node.props.testID === 'plugin-surface-machine-required'
        && typeof node.props.title === 'string')[0]?.props.title;
    const show = Modal.show.bind(Modal);
    const approvals = vi.fn();
    const modal = vi.spyOn(Modal, 'show').mockImplementation(config => {
        if (config.chrome?.testID !== 'app-shell-transient-interaction-dialog') return show(config);
        const { onCancel } = config.props as { onCancel: () => void };
        approvals();
        // Dismiss at the UI boundary. The presented confirmation and its settlement remain real.
        queueMicrotask(onCancel);
        return 'portable-press-confirmation';
    });
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(button()?.props.disabled).toBe(false);
        });
        await act(async () => { await button()!.props.onPress(); });
        expect(invocations).toHaveLength(1);
        expect(invocations[0]).toMatchObject({ machineId: chosen, expectedContributorOccurrenceId: a.occurrenceId,
            qualifiedActionId: actionId });
        expect(packaged.machineRpc.mock.calls.filter(([request]) =>
            request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)
            .map(([request]) => ({ machineId: request.machineId, accountId: request.accountId })))
            .toEqual([{ machineId: chosen, accountId: profileScope!.accountId }]);
        await act(async () => {
            storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, actions: { [formatQualifiedPluginActionId({ pluginId, localId: 'run' })]: { approvalRequiredSurfaces: ['ui'] } },
            }) } }));
        });
        await act(async () => { await button()!.props.onPress(); });
        expect(approvals).toHaveBeenCalledOnce();
        expect(invocations).toHaveLength(1);
        for (const [target, sentence] of [
            [missing, t('settingsPlugins.detailMissingTitle')],
            [offline, expect.any(String)],
            [readOnly, t('errors.permissionDenied')],
        ] as const) {
            await act(async () => { expect(choose(target)).toBe(true); });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(button()?.props.disabled ?? true, target).toBe(true);
                expect(recovery(), target).toEqual(sentence);
            });
        }
        expect(invocations).toHaveLength(1);
    } finally {
        modal.mockRestore();
        await screen.unmount();
    }
});
