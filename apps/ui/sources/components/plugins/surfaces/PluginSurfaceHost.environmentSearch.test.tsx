import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    PluginUiArtifactsManifestEntryV2Schema,
} from '@happier-dev/protocol/plugins/ui';
import type { PluginUiHostApi, RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';

import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PLUGIN_UI_PRIVATE_SURFACE_ENTRY_PROVIDER_KEY } from '@/components/plugins/pluginUiPrivateCarrierKeys';
import type { PluginReactNativeSurfaceModule } from '@/components/plugins/reactNative/PluginReactNativeSurface';
import { act, createDeferred, createPlainAccountEncryptionCurrentnessFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';

import { loadPluginUiHostSupport } from '../hostApi/loadPluginUiHostSupport';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

let loadedSeoModule: PluginReactNativeSurfaceModule | undefined;
vi.mock('@/components/plugins/reactNative/PluginReactNativeSurface', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/plugins/reactNative/PluginReactNativeSurface')>();
    return {
        ...original,
        PluginReactNativeSurface: (props: React.ComponentProps<typeof original.PluginReactNativeSurface>) =>
            <original.PluginReactNativeSurface {...props} module={loadedSeoModule} />,
    };
});

// Account Availability acquires the App package's declarations on first publication.
const bundledSeoManifest = PluginPortableReleaseManifestV1Schema.parse(
    (await import('../../../../../../packages/plugins/seo/src/manifest')).PLUGIN_MANIFEST);
const bundledSeoFile = { relativePath: 'react-native/seo-site-page-native/entry.cjs.bundle', bytes: new TextEncoder().encode('module.exports = {};') };
const bundledSeoGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'seo-site-page-native', tier: 'reactNative', entry: bundledSeoFile.relativePath,
    files: [{ relativePath: bundledSeoFile.relativePath, digest: computePluginUiArtifactSha256DigestV1(bundledSeoFile.bytes),
        byteSize: bundledSeoFile.bytes.byteLength }],
    digest: computePluginUiArtifactFileSetSha256DigestV1([bundledSeoFile]), builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
afterAll(installBundledPluginUiDeclarationsForTests([{
    pluginId: bundledSeoManifest.id,
    pluginVersion: bundledSeoManifest.version,
    packageName: '@happier-dev/plugins-seo',
    displayName: 'SEO & Growth',
    normalizedManifest: bundledSeoManifest,
    artifactGraphs: [bundledSeoGraph],
    entriesById: projectPluginPortableUiDeclarationsV1(bundledSeoManifest, [bundledSeoGraph]),
}]));

// Resolve the real host graph before the lazy placement mounts in the renderer.
await import('./PluginSurfaceHost');
await loadPluginUiHostSupport();

it('updates Search on the Environment Overview without a Machine supply', async () => {
    const { DeploymentEnvironmentPluginPages } = await import('@/components/projects/deployments/DeploymentEnvironmentPluginPages');
    const { selectDeploymentEnvironmentSearchPlacement } = await import('@/components/projects/deployments/deploymentEnvironmentPluginPageNavigation');
    const { renderSurface } = await import('../../../../../../packages/plugins/seo/src/ui/SeoSurface');
    const { SEO_ACTION_IDS, SEO_PLACED_HISTORY_RESOURCE_ID, SEO_SITES_RESOURCE_ID } = await import('../../../../../../packages/plugins/seo/src/seoActionIds');
    const { FATHOM, AUDIT, REPORT } = await import('../../../../../../packages/plugins/seo/src/ui/fixtures.testSupport');
    const { createPluginSurfaceDestinationNavigationBinding, PluginSurfaceDestinationNavigationBindingProvider } = await import('./pluginSurfaceDestinationNavigation');
    const accountId = 'account-a';
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://server-a',
        serverIdentityId: 'srv_server_a',
        accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }));
            }
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } },
                }));
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? new Response('{}', { status: 404 });
        }),
    });
    onTestFinished(() => connection.dispose());
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(storage.getState().endpointStatus).toBe('online'));
    await (await import('@/sync/api/account/apiAccountEncryptionMode')).fetchAccountEncryptionMode(connection.credentials);
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
    await sync.refreshPluginAccountAvailability();
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the restored Home and Account');
    await act(async () => publishMachineInventoryForTest(lifetime.scope, []));
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], inventoryComplete: true, intentReads: [],
    } });
    const projection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
    const searchPlacement = selectDeploymentEnvironmentSearchPlacement(projection);
    if (!projection || !searchPlacement) throw new Error('Expected the bundled Environment Search placement');
    const target = { kind: 'deploymentEnvironment', serverId: lifetime.scope.serverId,
        environmentId: FATHOM.environmentId!, controllerMachineId: 'deployment-controller', projectSourceId: 'project-source' } as const;
    const site = { ...FATHOM, serverId: target.serverId };
    const reviewed = AUDIT;
    if (!reviewed.crawl) throw new Error('Expected a finished crawl in the audit fixture');
    const { crawl } = reviewed;
    let audit = AUDIT;
    const snapshot = (value: unknown) => {
        const bytes = new TextEncoder().encode(JSON.stringify(value));
        return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
    };
    const inventory = snapshot({ items: [site] });
    const crawls = () => ({ items: [audit.crawl], searchSyncedAt: null });
    const history = () => snapshot(crawls());
    type HistoryListener = Parameters<PluginUiHostApi['watchResource']>[1];
    const histories = new Set<HistoryListener>();
    const historyAvailable = createDeferred<void>();
    const localId = (reference: unknown) => reference && typeof reference === 'object' && 'localId' in reference
        ? reference.localId : undefined;
    const readResource: PluginUiHostApi['readResource'] = async reference => {
        if (localId(reference) === SEO_SITES_RESOURCE_ID) return inventory;
        if (localId(reference) === SEO_PLACED_HISTORY_RESOURCE_ID) {
            await historyAvailable.promise;
            return history();
        }
        throw new Error('No Machine Resource on this page');
    };
    const watchResource: PluginUiHostApi['watchResource'] = async (reference, listener) => {
        if (localId(reference) === SEO_SITES_RESOURCE_ID) {
            return { subscriptionId: 'inventory', admittedDigest: inventory.digest, dispose() {} };
        }
        if (localId(reference) !== SEO_PLACED_HISTORY_RESOURCE_ID) throw new Error('No Machine Resource on this page');
        await historyAvailable.promise;
        histories.add(listener);
        return { subscriptionId: 'history', admittedDigest: history().digest, dispose: () => { histories.delete(listener); } };
    };
    const executeAction: PluginUiHostApi['executeAction'] = async reference => {
        switch (localId(reference)) {
            case SEO_ACTION_IDS.sitePlacement:
                return JSON.parse(JSON.stringify({ placement: { revision: 1, placement: { kind: 'machine', machineId: site.homeMachineId } } }));
            case SEO_ACTION_IDS.gscReport: return JSON.parse(JSON.stringify(REPORT));
            case SEO_ACTION_IDS.audit: return JSON.parse(JSON.stringify(audit));
            case SEO_ACTION_IDS.crawlsList: return JSON.parse(JSON.stringify(crawls()));
            default: throw new Error('Unexpected SEO Action');
        }
    };
    const resourceStore = {
        ...createPluginUiResourceStore({ client: { readResource, watchResource }, pluginId: bundledSeoManifest.id }),
        requiresMachine: (reference: Parameters<PluginUiHostApi['readResource']>[0]) => localId(reference) !== SEO_SITES_RESOURCE_ID,
    };
    const WithSeoTransport = ({ element, ...host }: Readonly<{ element: React.ReactElement }>) =>
        React.cloneElement(element as React.ReactElement<Record<string, unknown>>, { ...host, resourceStore });
    Object.assign(WithSeoTransport, { [PLUGIN_UI_PRIVATE_SURFACE_ENTRY_PROVIDER_KEY]: true });
    const boundHosts = new WeakMap<PluginUiHostApi, PluginUiHostApi>();
    let surface: SurfaceContext | undefined;
    // Only the loaded artifact and remote replies are fixtures. The Overview owns its actual host and readiness.
    loadedSeoModule = {
        renderSurface: (context: RenderContext) => {
            surface = context.surface;
            let hostApi = boundHosts.get(context.hostApi);
            if (!hostApi) {
                hostApi = { ...context.hostApi, readResource, watchResource, executeAction };
                boundHosts.set(context.hostApi, hostApi);
            }
            return <WithSeoTransport element={renderSurface({ ...context, hostApi }) as React.ReactElement} />;
        },
    };
    const shell = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const, interactionEnabled: true,
        machineId: null, serverId: target.serverId, platform: 'web' as const, accountLifetime: lifetime,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {} };
    const navigation = createPluginSurfaceDestinationNavigationBinding({
        targetKind: 'deploymentEnvironment', placements: [searchPlacement], accountLifetime: lifetime, projection,
    });
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={shell}>
        <PluginSurfaceDestinationNavigationBindingProvider binding={navigation}>
            <DeploymentEnvironmentPluginPages target={target} lifetime={lifetime}
                catalog={{ projection: shell, pages: [], binding: navigation, hasWorkbenchPage: false, searchPlacement }} />
        </PluginSurfaceDestinationNavigationBindingProvider>
    </AppShellPluginUiProjectionValueProvider>);
    try {
        await vi.waitFor(() => expect(surface?.target).toMatchObject(target));
        expect(surface?.machineExecutionReady).toBe(false);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Open in SEO'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Fix with agent'));
        await act(async () => historyAvailable.resolve());
        async function publish(next: typeof audit) {
            audit = next;
            await act(async () => {
                for (const listener of histories) listener({ version: 1, kind: 'invalidated', subscriptionId: 'history', digest: history().digest });
            });
        }
        await publish({ ...reviewed, crawl: { ...crawl, crawlId: 'clean-crawl' }, findings: [], extensions: [] });
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Fix with agent'));
        expect(screen.getTextContent()).toContain('Open in SEO');
        await publish({ ...reviewed, crawl: { ...crawl, crawlId: 'next-fault' } });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Fix with agent'));
    } finally {
        historyAvailable.resolve();
        await act(async () => screen.unmount());
        loadedSeoModule = undefined;
    }
});
