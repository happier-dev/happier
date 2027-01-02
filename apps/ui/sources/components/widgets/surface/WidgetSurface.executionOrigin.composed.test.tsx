import * as React from 'react';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { ANALYTICS_VIEW_DETAIL_SURFACE_V1, DATABASE_CONNECTION_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_COLLECTION_ID_V1,
    analyticsViewDetailLocationV1, encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_QUERY_PATH_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1,
    HostedAnalyticsChangedV1Schema, HostedAnalyticsQueryInputV1Schema, HostedAnalyticsWatchV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonPluginUiResourceReadRequestSchema, DaemonPluginUiResourceReadResponseSchema,
    DaemonPluginUiTargetedContributionsReadResponseSchema, DaemonProjectionDeferredSectionsResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema,
    PluginAvailabilityMaterializationsReadActionOutputV1Schema, PluginMachineMaterializationV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDocumentContentTypeV1';
import { PLUGIN_MANIFEST as WORKBENCH_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';
import { encodePluginCollectionLogicalValueV1, type PluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { PluginCollectionContractReadRequestV1Schema, PluginCollectionGetRequestV1Schema,
    PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    normalizePluginAccountCollectionContractV1, normalizePluginAccountCollectionContractsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1, PluginCollectionSharingGetRequestV1Schema,
    PluginCollectionSharingResourceV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { PluginAccountCollectionContributionV1Schema } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { t } from '@/text';
import { createWidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { act, renderScreen, flushHookEffects, standardCleanup, createDeferred } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPluginUiExecutionOriginCandidatePublication, unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { installBundledPluginUiArtifactsForTests, installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { storage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { AppShellPluginUiProjectionProvider, useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { SideChatHost } from '@/components/sessions/sideChat/SideChatHost';
import { CurrentUiContextProvider } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginAppPageScreen } from '@/components/appShell/plugins/PluginAppPageScreen';
import { BoardWidgetCard } from '@/components/boards/cards/BoardWidgetCard';
import { PluginHostedWebPane } from '@/components/plugins/hostedWeb/PluginHostedWebPane';
import { PluginSurfaceHost } from '@/components/plugins/surfaces/PluginSurfaceHost';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { WidgetSurface } from './WidgetSurface';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { readProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { createAuthoredAdmittedPluginRuntimeFixture } from '../../../../../cli/src/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '../../../../../cli/src/plugins/testkit/manifestV2Fixture';
import { registerDaemonContributionRegistryProjectionHandler, invalidateDaemonContributionRegistryProjectionCache } from '../../../../../cli/src/rpc/handlers/daemonContributionRegistryProjection';
import type { RpcHandler } from '../../../../../cli/src/api/rpc/types';
import { buildPluginMountedActionsProjectionV2, buildResourcesById } from '../../../../../cli/src/plugins/projection/registry/projection/v2';
import { readInstalledPluginCatalog } from '../../../../../cli/src/plugins/projection/catalog/installed';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { PLUGIN_MANIFEST as ANALYTICS_VIEWS_MANIFEST } from '../../../../../../packages/plugins/analytics-views/src/manifest';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID } from '../../../../../../packages/plugins/analytics-views/src/actionIds';
import { bindMachineAdministrationTargetPreferencesFixture, machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';
import { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } from '../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(rpc));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => {
    setSocketInitialCurrentnessBoundary(() => undefined);
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
});

let nextBundleAsset = 123690;

const disposeViewAppPackage: Array<() => void | Promise<void>> = [];
let viewAppPackage: ReturnType<typeof buildViewAppPackage> | undefined;

afterAll(async () => {
    for (const dispose of disposeViewAppPackage.reverse()) await dispose();
});

// A device retains the packaged files across account/surface changes.
function prepareViewAppPackage() {
    return viewAppPackage ??= buildViewAppPackage();
}

async function buildViewAppPackage() {
    const [{ mkdtemp, readFile, rm, writeFile }, { join, resolve }, { tmpdir }, { File }, { Asset },
        { buildUniversalPluginUiArtifacts }, { sourcePluginUiBuildOptions }, { loadVitestPackageForNodeRequire }] =
        await Promise.all([
            import('node:fs/promises'), import('node:path'), import('node:os'), import('expo-file-system'), import('expo-asset'),
            import('../../../../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts'),
            import('../../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs'), import('@/dev/vitestRnShim'),
        ]);
    const repoRoot = resolve(import.meta.dirname, '../../../../../..');
    const scratch = await mkdtemp(join(tmpdir(), 'happier-hosted-view-test-'));
    disposeViewAppPackage.push(() => rm(scratch, { recursive: true, force: true }));
    const packages = [
        { directory: 'analytics-views', manifest: ANALYTICS_VIEWS_MANIFEST },
        { directory: 'database-workbench', manifest: WORKBENCH_MANIFEST },
    ];
    const prepared = await Promise.all(packages.map(async ({ directory, manifest }) => {
        const manifestPath = join(scratch, `${directory}.json`);
        await writeFile(manifestPath, JSON.stringify(manifest));
        const built = await buildUniversalPluginUiArtifacts(join(repoRoot, 'packages/plugins', directory), manifestPath, {
            ...(await sourcePluginUiBuildOptions({ repoRoot })), outputDir: join(scratch, directory),
        });
        const graphs = built.manifest.entries.filter(graph => graph.tier === 'reactNative');
        const declaration = await projectBundledPluginUiDeclaration({ packageName: `@happier-dev/plugins-${directory}`,
            packageVersion: manifest.version, manifest, artifactGraphs: graphs });
        return { artifactsRoot: built.artifactsRoot, manifest, graphs, declaration };
    }));
    const hostModules = new Set(prepared.flatMap(({ graphs }) => graphs.flatMap(graph => graph.executable.hostModules ?? [])));
    for (const specifier of hostModules) {
        if (specifier.startsWith('@happier-dev/')) disposeViewAppPackage.push(await loadVitestPackageForNodeRequire(specifier));
    }
    const artifacts = (await Promise.all(prepared.map(({ artifactsRoot, manifest, graphs }) => Promise.all(graphs.map(async graph => ({
        pluginId: manifest.id, artifactId: graph.artifactId, tier: graph.tier, digest: graph.digest,
        releaseVersion: manifest.version, artifactGraph: graph,
        files: await Promise.all(graph.files.map(async entry => {
            const id = nextBundleAsset++;
            const uri = `file:///view-app-test-${id}.bundle`;
            const file = new File(uri);
            file.writeSync(await readFile(join(artifactsRoot, entry.relativePath)));
            disposeViewAppPackage.push(() => file.delete());
            return { relativePath: entry.relativePath, asset: id, uri };
        })),
    })))))).flat();
    disposeViewAppPackage.push(installBundledPluginUiArtifactsForTests(artifacts));
    const files = new Map(artifacts.flatMap(artifact => artifact.files.map(file => [file.asset, file.uri] as const)));
    const fromModule = Asset.fromModule;
    const packageBoundary = vi.spyOn(Asset, 'fromModule').mockImplementation(assetId => {
        const uri = typeof assetId === 'number' ? files.get(assetId) : undefined;
        if (!uri) return fromModule(assetId);
        const asset = Asset.fromURI(uri);
        asset.localUri = uri;
        asset.downloaded = true;
        return asset;
    });
    disposeViewAppPackage.push(() => { packageBoundary.mockRestore(); });
    return prepared;
}

async function installViewAppPackage(viewEntries?: ReturnType<typeof projectPluginPortableUiDeclarationsV1>): Promise<void> {
    const prepared = await prepareViewAppPackage();
    installBundledPluginUiDeclarationsForTest(prepared.map(({ manifest, declaration }) =>
        viewEntries && manifest.id === ANALYTICS_VIEWS_PLUGIN_ID ? { ...declaration, entriesById: viewEntries } : declaration));
}

function BoardCard(props: Omit<React.ComponentProps<typeof BoardWidgetCard>, 'descriptor'>) {
    const { pluginUiProjection } = useAppShellPluginUiProjectionCurrentness();
    return <BoardWidgetCard {...props} descriptor={readWidgetDescriptor(pluginUiProjection, props.placement.instance.definition)} />;
}

/** Persisted rows at the Workbench collection transport boundary. The App runs both placement Actions. */
function sqliteConnectionRows(accountId: string, serverIdentityId: string, machine?: Readonly<{
    id: string;
    installationId: string;
    snapshots: readonly { serverIdentityId: string; machineId: string; materializations: readonly unknown[] }[];
}>, ownerAccountId = accountId) {
    const savedQuery = { ownerAccountId, rowId: 'query.revision-1', revision: 1 };
    const connectionRef = { ownerAccountId, connectionId: 'orders-db' };
    const values: readonly { collectionId: string; value: PluginCollectionLogicalValueV1 }[] = [
        { collectionId: SAVED_DATABASE_QUERY_COLLECTION_ID_V1, value: {
            rowId: savedQuery.rowId, connectionOwnerAccountId: ownerAccountId, connectionId: connectionRef.connectionId,
            body: { ...savedQuery, connectionRef, queryId: 'orders', label: 'Recent orders', visibility: 'private',
                sql: 'SELECT id FROM orders ORDER BY id', parameters: [] }, events: [],
        } },
        { collectionId: DATABASE_CONNECTION_COLLECTION_ID_V1, value: {
            ...connectionRef, engine: 'sqlite', label: 'Orders', savedSecretRef: 'opaque-orders-secret',
            placement: 'machine', agentAccess: 'read', projectKey: 'orders',
            originScope: { kind: 'worktree', accountId, projectKey: 'orders', installationId: machine?.installationId ?? 'widget-install-widget-a',
                workspace: { serverId: serverIdentityId, machineId: machine?.id ?? 'widget-a', workspaceId: 'orders', rootPath: '/warehouse' } },
        } },
    ];
    const manifest = PluginPortableReleaseManifestV1Schema.parse(WORKBENCH_MANIFEST);
    const rows = new Map(values.map(({ collectionId, value }) => {
        const contribution = manifest.contributes.accountCollections?.find(collection => collection.id === collectionId);
        if (!contribution) throw new Error(`Missing Workbench collection ${collectionId}`);
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id,
            contribution: PluginAccountCollectionContributionV1Schema.parse(contribution) });
        const result = encodePluginCollectionLogicalValueV1({ contract, value, isValidLogicalValue: () => true,
            encryptionMode: 'plain', material: null, writePolicy: null, randomBytes: length => new Uint8Array(length) });
        if (result.status !== 'encoded') throw new Error(`Could not encode Workbench row ${collectionId}: ${result.reason}`);
        const { rowId, content, projection } = result;
        return [collectionId, { contract, row: { rowId, content, projection, revision: 1 } }] as const;
    }));
    const writableCollections = normalizePluginAccountCollectionContractsV1({ pluginId: manifest.id,
        contributions: manifest.contributes.accountCollections }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
        ({ pluginId, collectionId, schemaVersion, contractDigest }));
    const intent = { pluginId: manifest.id, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled',
        writableCollections, revision: 'sqlite-fixture-intent' };
    const readCollections = new Set<string>();
    return { savedQuery, readCollections, answer(path: string, init?: RequestInit): Response | null {
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            return Response.json(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({
                availabilityCursor: 1, snapshots: machine?.snapshots ?? [], inventoryComplete: true, releases: [],
            }));
        }
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            const request = PluginAvailabilityIntentsListActionInputV1Schema.parse(JSON.parse(String(init?.body)));
            const pluginIds = (request.pluginIds?.includes(manifest.id) ?? true) ? [manifest.id] : [];
            const ids = request.pluginIds ?? [...new Set([...pluginIds, ...(request.knownPluginIds ?? [])])];
            return Response.json(PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
                pluginIds, failedPluginIds: [], intentReads: ids.map(pluginId => ({ pluginId, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, intent: pluginId === manifest.id ? intent : null,
                    release: null, uiArtifacts: [], packageAssets: [],
                } })),
            }));
        }
        if (path === PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1) {
            const request = PluginCollectionContractReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const entry = rows.get(request.ref.collectionId);
            if (entry) return Response.json({ access: 'readOnly', ...(!request.omitContract ? { contract: entry.contract } : {}) });
        }
        // Somebody else's rows: the saved query is shared with this Account and its connection is not.
        if (path === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get) {
            const request = PluginCollectionSharingGetRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const row = rows.get(request.collectionId)?.row;
            readCollections.add(request.collectionId);
            if (request.collectionId !== SAVED_DATABASE_QUERY_COLLECTION_ID_V1 || request.ownerAccountId !== ownerAccountId
                || row?.rowId !== request.rowId) return Response.json({ error: 'collection_unavailable' }, { status: 404 });
            return Response.json(PluginCollectionSharingResourceV1Schema.parse({ ownerAccountId, pluginId: request.pluginId,
                collectionId: request.collectionId, rowId: row.rowId, access: 'view', encryptionMode: 'plain', encryptedDataKey: null, row }));
        }
        if (path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1) {
            const request = PluginCollectionGetRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const row = rows.get(request.collectionId)?.row;
            if (row?.rowId === request.rowId) {
                readCollections.add(request.collectionId);
                return Response.json({ row, absenceEpoch: 0 });
            }
            if (row) return Response.json({ row: null, absenceEpoch: 0 });
        }
        return null;
    } };
}

it.each([
    { mode: 'plain', surface: 'Board', source: 'hosted analytics' },
    { mode: 'e2ee', surface: 'Board', source: 'hosted analytics' },
    { mode: 'plain', surface: 'View page', source: 'hosted analytics' },
    { mode: 'e2ee', surface: 'View page', source: 'hosted analytics' },
    { mode: 'plain', surface: 'Board', source: 'SQLite' },
    { mode: 'plain', surface: 'View page', source: 'SQLite' },
] as const)('shows a $source $surface with zero Machines on a $mode Account', async ({ mode, surface, source }) => {
    await installViewAppPackage();
    rpc.mockReset();
    const scenarioId = [source === 'SQLite' ? 'sqlite' : 'hosted', surface === 'Board' ? 'board' : 'page', mode].join('-');
    const accountId = `widget-viewer-${scenarioId}`;
    const serverIdentityId = `srv_widget_${scenarioId}`;
    const artifactId = 'fa23cbbb-40a9-4c55-8189-3acdb9a03f4e';
    const sqlite = source === 'SQLite' ? sqliteConnectionRows(accountId, serverIdentityId) : null;
    const secret = mode === 'e2ee' ? Buffer.alloc(32, 7) : undefined;
    const credentials = secret ? {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        secret: secret.toString('base64url'),
    } : undefined;
    const currentness = secret ? await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret, homeId: serverIdentityId, accountId,
    }) : undefined;
    if (currentness) setSocketInitialCurrentnessBoundary(() => currentness);
    const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: mode });
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, { machines: [] });
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } },
    } }, capabilities: { serverIdentity: { serverIdentityId } } });
    const exerciseReopen = source === 'hosted analytics' && surface === 'Board' && mode === 'e2ee';
    let placementGate: ReturnType<typeof createDeferred<void>> | undefined;
    let heldReads = 0;
    let hostedValue = exerciseReopen ? 21 : 23;
    const dayMs = 86_400_000;
    const savedAtMs = Date.UTC(2026, 11, 31, 1, 26);
    const openedAtMs = Date.UTC(2026, 11, 31, 10);
    let latestHostedPeriod: { since: number; until: number } | undefined;
    let hostedReads = 0;
    const firstEnvironment = 'hosted-analytics-environment';
    const secondEnvironment = 'another-analytics-environment';
    const secondArtifactId = 'c0efd41f-cb8f-4e16-bc01-4ba3e2f727a0';
    const switchSource = source === 'hosted analytics' && surface === 'Board' && mode === 'plain';
    let refuseSecondWatch = true;
    let secondWatchRequests = 0;
    let reconnectSecond: (() => void) | undefined;
    let refuseAnalyticsRead = false;
    const watchAnswers = new Map<string, boolean>();
    const subscriptions = new Map<string, () => void>();
    let notifyHostedAnalytics: (() => void) | undefined;
    const connection = await restoreServerAccountForTest({ serverUrl: `https://${scenarioId}.widget-auto.test`, serverIdentityId, accountId,
        credentials,
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            socket.id = 'hosted-view-watch';
            const emitWithAck = socket.emitWithAck.bind(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, ...args) => {
                if (event !== HOSTED_ANALYTICS_WATCH_EVENT_V1) return emitWithAck(event, ...args);
                const demand = HostedAnalyticsWatchV1Schema.parse(args[0]);
                const accepted = demand.environmentId !== secondEnvironment || !refuseSecondWatch;
                watchAnswers.set(demand.environmentId, accepted);
                if (demand.environmentId === secondEnvironment) {
                    secondWatchRequests++;
                    reconnectSecond = () => {
                        subscriptions.delete(secondEnvironment);
                        socket.id = `hosted-view-watch-${secondWatchRequests}`;
                        for (const listener of socket.listeners('connect')) listener();
                    };
                }
                if (!accepted) return { ok: false, code: 'hosted_analytics_watch_unavailable' };
                const notify = () => {
                    const notice = HostedAnalyticsChangedV1Schema.parse({ v: 1, subscriptionId: demand.subscriptionId });
                    for (const listener of socket.listeners(HOSTED_ANALYTICS_CHANGED_EVENT_V1)) listener(notice);
                };
                subscriptions.set(demand.environmentId, notify);
                if (demand.environmentId === firstEnvironment) notifyHostedAnalytics = notify;
                return { ok: true };
            });
        },
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (currentness && path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (currentness && path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, () => null);
            if (path === HOSTED_ANALYTICS_QUERY_PATH_V1) {
                const query = HostedAnalyticsQueryInputV1Schema.parse(JSON.parse(String(init?.body)));
                expect(query.operation).toBe('breakdown');
                if (refuseAnalyticsRead) {
                    return Response.json({ ok: false, code: 'deployment_access_denied' }, { status: 403 });
                }
                latestHostedPeriod = { since: query.input.since, until: query.input.until };
                const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.result.parse({
                    rows: [{ key: `Hosted analytics page ${hostedValue}`, events: hostedValue, uniqueActors: hostedValue - 1 }],
                    hasMore: false,
                });
                const response = Response.json({ ok: true, result });
                hostedReads++;
                return response;
            }
            const collections = sqlite?.answer(path, init);
            if (collections) return collections;
            if (placementGate && path === '/v1/artifacts/read' && init?.method === 'POST') {
                heldReads++;
                await placementGate.promise;
            }
            const artifactResponse = artifactStore.handle(path, init);
            if (artifactResponse) return artifactResponse;
            return http.request(url, init);
        },
    });
    onTestFinished(() => connection.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    primeServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, snapshot: { status: 'ready', features } });
    await publishMachineInventoryForTest(lifetime.scope, []);
    const artifacts = await captureLazyActionAccountContext(lifetime.scope.serverId);
    try {
        const hostedSource = (environmentId: string) => encodeAnalyticsViewArtifact({
            title: 'Hosted pageviews', source: { kind: 'product-analytics', query: { operation: 'breakdown', input: {
                serverId: lifetime.scope.serverId, environmentId, since: savedAtMs - dayMs, until: savedAtMs,
                dimension: { kind: 'path' }, limit: 10,
            } } }, presentation: { kind: 'chart', measure: 'events' },
        });
        await artifacts.createArtifactDocument({ artifactId, ...(sqlite ? encodeAnalyticsViewArtifact({
            title: 'SQLite orders', source: { kind: 'database-query', savedQuery: sqlite.savedQuery },
            presentation: { kind: 'table' },
        }) : hostedSource(firstEnvironment)) });
        if (switchSource) {
            await artifacts.createArtifactDocument({ artifactId: secondArtifactId, ...hostedSource(secondEnvironment) });
        }
        expect(artifactStore.read(artifactId)?.encryptionMode).toBe(mode);
    } finally {
        artifacts.dispose();
    }
    const snapshotSlot = createWidgetSnapshotCaptureSlot();
    const owner = { kind: 'workBoard' as const, boardId: 'orders-board' };
    const scope = { ...lifetime.scope, owner };
    const instance = { v: 1 as const, id: 'latest-copy',
        definition: { kind: 'installed' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
        bindings: { artifactId: { kind: 'value' as const, value: artifactId } },
    };
    const surfaceContent = (viewArtifactId = artifactId) => <InjectedAuthProvider credentials={connection.credentials}>
        <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><SideChatHost enabled>
        <AppShellPluginUiProjectionProvider>
            {surface === 'Board' ? <BoardCard boardId={owner.boardId}
                placement={{ kind: 'widget', ref: { surface: scope, instanceId: instance.id },
                    instance: viewArtifactId === artifactId ? instance : {
                        ...instance, bindings: { artifactId: { kind: 'value', value: viewArtifactId } },
                    }, size: 'full' }}
                scope={scope} admittedViewer={lifetime.scope} size="full" index={0} count={1} snapshotSlot={snapshotSlot}
                dispatch={async () => { throw new Error('Viewing the card must not write the Board'); }} active testID="widget-auto" />
                : <PluginAppPageScreen {...ANALYTICS_VIEW_DETAIL_SURFACE_V1}
                    subPath={analyticsViewDetailLocationV1({ artifactId }).subPath ?? ''} />}
        </AppShellPluginUiProjectionProvider>
        </SideChatHost></CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
    </InjectedAuthProvider>;
    const renderSurface = () => renderScreen(surfaceContent());
    if (exerciseReopen) placementGate = createDeferred<void>();
    const clock = exerciseReopen ? vi.spyOn(Date, 'now').mockReturnValue(openedAtMs) : undefined;
    if (clock) onTestFinished(() => { clock.mockRestore(); });
    let screen = await renderSurface();
    const pendingMounts: number[] = [];
    const settlePlacement = async () => {
        if (!placementGate) return;
        await vi.waitFor(() => expect(heldReads).toBeGreaterThan(0));
        await flushHookEffects();
        pendingMounts.push(screen.tree.root.findAllByType(PluginSurfaceHost).length);
        placementGate.resolve();
        placementGate = undefined;
    };
    const showsAnalytics = () => vi.waitFor(() => {
        const label = `Hosted analytics page ${hostedValue}`;
        const bucket = screen.findHostByTestId(`plugin-declarative-chart-bucket-${JSON.stringify(label)}`);
        expect(bucket?.props.accessibilityLabel ?? screen.getTextContent()).toContain(label);
    });
    async function layoutChart() {
        await vi.waitFor(() => expect(screen.findHostByTestId('plugin-declarative-chart'), screen.getTextContent()).not.toBeNull());
        const chart = screen.findHostByTestId('plugin-declarative-chart')!;
        await act(async () => chart.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 180 } } }));
    }
    try {
        await settlePlacement();
        if (sqlite) {
            await vi.waitFor(() => {
                const diagnostics = screen.tree.root.findAll(node => typeof node.type === 'string'
                    && typeof node.props.testID === 'string' && node.props.testID.includes('-diagnostic-'))
                    .map(node => String(node.props.testID));
                expect(sqlite.readCollections, [screen.getTextContent(), ...diagnostics].join('\n')).toEqual(new Set([
                    SAVED_DATABASE_QUERY_COLLECTION_ID_V1, DATABASE_CONNECTION_COLLECTION_ID_V1,
                ]));
            });
            // The saved connection names a specific Machine, even when inventory is empty.
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.machineNoLongerAvailable')));
            expect(rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(0);
            return;
        }
        await vi.waitFor(() => {
            const diagnostics = screen.tree.root.findAll(node => typeof node.type === 'string'
                && typeof node.props.testID === 'string' && node.props.testID.includes('-diagnostic-'))
                .map(node => String(node.props.testID));
            expect(hostedReads, [screen.getTextContent(), ...diagnostics].join('\n')).toBeGreaterThan(0);
        });
        await layoutChart();
        await showsAnalytics();
        if (exerciseReopen) expect(latestHostedPeriod).toEqual({ since: openedAtMs - dayMs, until: openedAtMs });
        if (exerciseReopen) {
            await screen.unmount();
            // Reuse the Board's previously saved binding. Change the data without a mounted observer or a Refresh.
            hostedValue = 48;
            heldReads = 0;
            placementGate = createDeferred<void>();
            screen = await renderSurface();
            await settlePlacement();
            await showsAnalytics();
            expect(screen.getTextContent()).not.toContain('stale_surface');
            expect(pendingMounts, 'The same saved binding showed 21 first and 48 after reopening, without stale_surface').toEqual([0, 0]);
        }
        hostedValue = 47;
        if (surface === 'Board') {
            await vi.waitFor(() => expect(snapshotSlot.capture()?.current).toBe(true));
            await act(async () => { await snapshotSlot.capture()!.refresh(); });
        } else {
            const refresh = screen.tree.root.findAll(node => node.props.title === 'Refresh'
                && typeof node.props.onPress === 'function').at(0);
            expect(refresh).toBeDefined();
            await act(async () => { await refresh!.props.onPress(); });
        }
        await showsAnalytics();
        await vi.waitFor(() => expect(notifyHostedAnalytics).toBeDefined());
        await flushHookEffects();
        const readsBeforeChange = hostedReads;
        await act(async () => {
            hostedValue = 59;
            notifyHostedAnalytics!();
        });
        await showsAnalytics();
        await flushHookEffects();
        expect(hostedReads).toBe(readsBeforeChange + 1);
        if (switchSource) {
            hostedValue = 61;
            await screen.update(surfaceContent(secondArtifactId));
            await showsAnalytics();
            await vi.waitFor(() => expect(watchAnswers.get(secondEnvironment)).toBe(false));
            await flushHookEffects();

            // The server only fans a committed change out to admitted watches.
            const readsBeforeUnwatchedChange = hostedReads;
            await act(async () => {
                hostedValue = 62;
                subscriptions.get(secondEnvironment)?.();
            });
            await flushHookEffects();
            expect(hostedReads).toBe(readsBeforeUnwatchedChange);
            const retryId = 'plugin-declarative-document-source-retry';
            expect(screen.findHostByTestId(retryId), 'A chart with a refused watch should offer Retry').not.toBeNull();
            expect(screen.findByTestId('plugin-declarative-document-source-status:stale')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Hosted analytics page 61');

            expect(secondWatchRequests).toBe(1);
            await act(async () => reconnectSecond!());
            expect(secondWatchRequests, 'Reconnect should redeclare a refused watch').toBe(2);
            expect(screen.findHostByTestId(retryId)).not.toBeNull();
            expect(screen.findByTestId('plugin-declarative-document-source-status:stale')).not.toBeNull();

            await flushHookEffects();
            expect(secondWatchRequests, 'A refused acknowledgement must not cause another request').toBe(2);
            refuseSecondWatch = false;
            await act(async () => reconnectSecond!());
            expect(secondWatchRequests, 'The next reconnect should retry without a press').toBe(3);
            await vi.waitFor(() => expect(watchAnswers.get(secondEnvironment)).toBe(true));
            await showsAnalytics();
            expect(screen.findHostByTestId(retryId)).toBeNull();

            await act(async () => {
                hostedValue = 63;
                subscriptions.get(secondEnvironment)!();
            });
            await showsAnalytics();

            refuseSecondWatch = true;
            await act(async () => reconnectSecond!());
            await vi.waitFor(() => expect(screen.findHostByTestId(retryId)).not.toBeNull());
            refuseSecondWatch = false;
            hostedValue = 64;
            await screen.pressByTestIdAsync(retryId);
            await showsAnalytics();
            expect(screen.findHostByTestId(retryId)).toBeNull();

            await act(async () => {
                refuseAnalyticsRead = true;
                subscriptions.get(secondEnvironment)!();
            });
            await vi.waitFor(() => {
                expect(screen.findByTestId('plugin-declarative-document-source-status:unavailable')).not.toBeNull();
                expect(screen.getTextContent()).not.toContain('Hosted analytics page 64');
            });
        }
        if (surface === 'View page' || exerciseReopen) {
            await screen.unmount();
            clock?.mockReturnValue(openedAtMs + dayMs);
            hostedValue = 71;
            screen = await renderSurface();
            if (exerciseReopen) await layoutChart();
            await showsAnalytics();
            if (exerciseReopen) expect(latestHostedPeriod).toEqual({ since: openedAtMs, until: openedAtMs + dayMs });
        }
        expect(rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(0);
    } finally {
        placementGate?.resolve();
        await screen.unmount();
    }
});

it.each(['not shared', 'offline'] as const)('opens a saved View page whose database is %s: a Machine is named only where one helps', async scenario => {
    await installViewAppPackage();
    rpc.mockReset();
    const refused = scenario === 'not shared';
    const scenarioId = refused ? 'connection-not-shared' : 'owner-offline';
    const accountId = `view-reader-${scenarioId}`;
    const serverIdentityId = `srv_view_${scenarioId}`;
    const artifactId = 'fa23cbbb-40a9-4c55-8189-3acdb9a03f4e';
    const machine = createHydratedPlainMachineFixture({ id: 'widget-a', accountId, machine: { active: false, activeAt: 0 } });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
    if (!machine.installationId) throw new Error('Expected the Machine installation');
    const sqlite = sqliteConnectionRows(accountId, serverIdentityId,
        { id: machine.id, installationId: machine.installationId, snapshots: [] }, refused ? 'database-owner' : accountId);
    const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, { machines: [row] });
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } },
    } }, capabilities: { serverIdentity: { serverIdentityId } } });
    const connection = await restoreServerAccountForTest({ serverUrl: `https://${scenarioId}.widget-auto.test`, serverIdentityId, accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === row.id ? row : null);
            return sqlite.answer(path, init) ?? artifactStore.handle(path, init) ?? http.request(url, init);
        },
    });
    onTestFinished(() => connection.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    primeServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, snapshot: { status: 'ready', features } });
    await publishMachineInventoryForTest(lifetime.scope, [machine]);
    // The reader once chose their own computer for Data Views; it is off now.
    bindMachineAdministrationTargetPreferencesFixture(lifetime.scope).replace({
        [`plugin.runOn:${ANALYTICS_VIEW_DETAIL_SURFACE_V1.pluginId}`]: { serverIdentityId, machineId: machine.id },
    });
    const artifacts = await captureLazyActionAccountContext(lifetime.scope.serverId);
    try {
        await artifacts.createArtifactDocument({ artifactId, ...encodeAnalyticsViewArtifact({ title: 'SQLite orders',
            source: { kind: 'database-query', savedQuery: sqlite.savedQuery }, presentation: { kind: 'table' } }) });
    } finally { artifacts.dispose(); }
    const inApp = (content: React.ReactNode) => <InjectedAuthProvider credentials={connection.credentials}>
        <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><SideChatHost enabled>
        <AppShellPluginUiProjectionProvider>{content}</AppShellPluginUiProjectionProvider>
        </SideChatHost></CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
    </InjectedAuthProvider>;
    const screen = await renderScreen(inApp(<PluginAppPageScreen {...ANALYTICS_VIEW_DETAIL_SURFACE_V1}
        subPath={analyticsViewDetailLocationV1({ artifactId }).subPath ?? ''} />));
    // The title bar belongs to the navigator; draw the actions the page hands it.
    const renderTitleBarActions = async () => {
        const headerRight = screen.tree.root.findAll(node => typeof node.props.options?.headerRight === 'function').at(-1)
            ?.props.options.headerRight as (() => React.ReactNode) | undefined;
        if (!headerRight) throw new Error('Expected the page to hand the title bar its actions');
        return renderScreen(inApp(headerRight()));
    };
    try {
        await vi.waitFor(() => expect(sqlite.readCollections).toContain(DATABASE_CONNECTION_COLLECTION_ID_V1));
        if (refused) {
            await vi.waitFor(() => expect(screen.findByTestId('plugin-app-page-unavailable'), screen.getTextContent()).not.toBeNull());
            expect.soft(screen.getTextContent()).toContain(t('plugins.database.failure.database_connection_not_shared'));
        } else {
            await vi.waitFor(() => expect(screen.getTextContent()).toMatch(/ is offline/));
        }
        const titleBar = await renderTitleBarActions();
        try {
            await flushHookEffects();
            const chip = titleBar.findByTestId('plugin-page-execution.chip');
            if (refused) expect.soft(chip, titleBar.getTextContent()).toBeNull();
            else expect(chip, titleBar.getTextContent()).not.toBeNull();
        } finally { await titleBar.unmount(); }
    } finally { await screen.unmount(); }
});

it.each([
    { count: 1, delayed: false, targeted: false, target: 'workBoard', retirement: 'none', availability: 'online', encrypted: true },
    { count: 1, delayed: false, targeted: false, target: 'workBoard', retirement: 'none', availability: 'offline', encrypted: true },
    { count: 1, delayed: false, targeted: false, target: 'workBoard', retirement: 'none', availability: 'missing', encrypted: true },
    { count: 1, delayed: false, targeted: false, target: 'workBoard', retirement: 'none', availability: 'online', encrypted: false },
    { count: 1, delayed: false, targeted: false, target: 'app', retirement: 'none' },
    { count: 2, delayed: false, targeted: false, target: 'app', retirement: 'none' },
    { count: 1, delayed: true, targeted: false, target: 'app', retirement: 'none' },
    { count: 1, delayed: false, targeted: false, target: 'project', retirement: 'none' },
    { count: 1, delayed: false, targeted: true, target: 'app', retirement: 'none' },
    // PRs & Issues on Home: its rows come from sources other plugins contribute, read on the chosen Machine.
    { count: 1, delayed: false, targeted: true, target: 'app', retirement: 'none', contributedOnly: true },
    { count: 2, delayed: false, targeted: true, target: 'app', retirement: 'none', contributedOnly: true },
    { count: 1, delayed: true, targeted: false, target: 'app', retirement: 'unmount' },
    { count: 1, delayed: true, targeted: false, target: 'app', retirement: 'request' },
    { count: 1, delayed: true, targeted: false, target: 'app', retirement: 'account' },
    { count: 1, delayed: true, targeted: false, target: 'app', retirement: 'occurrence' },
] as const)(
    'loads an unpinned $target widget on $count Machines (%j)', async (scenario) => {
    const { count, delayed, targeted, target, retirement } = scenario;
    const analytics = target === 'workBoard';
    const contributedOnly = 'contributedOnly' in scenario;
    const availability = 'availability' in scenario ? scenario.availability : 'online';
    const pluginId = analytics ? ANALYTICS_VIEWS_PLUGIN_ID : 'acme.widget-run-on';
    const artifactId = 'fa23cbbb-40a9-4c55-8189-3acdb9a03f4e';
    const viewManifest = analytics ? PluginPortableReleaseManifestV1Schema.parse(ANALYTICS_VIEWS_MANIFEST) : null;
    const excludedArtifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const sourceRun = target === 'workBoard' && availability === 'online' && !scenario.encrypted;
    const projectedViewEntries = viewManifest ? projectPluginPortableUiDeclarationsV1(viewManifest) : undefined;
    let viewEntries = projectedViewEntries;
    if (sourceRun && projectedViewEntries) {
        const id = `surfacePlacement:${pluginId}:${ANALYTICS_VIEW_WIDGET_ID}`;
        const entry = projectedViewEntries[id]!;
        // A source-run Home has the installed declaration and no bundled first paint.
        const { model: _model, ...renderer } = entry.renderer as Record<string, unknown>;
        viewEntries = { ...projectedViewEntries, [id]: { ...entry, renderer } };
    }
    if (viewManifest && viewEntries) {
        const declaration = {
            pluginId, pluginVersion: viewManifest.version, displayName: 'Analytics Views',
            packageName: '@happier-dev/plugins-analytics-views', normalizedManifest: viewManifest,
            entriesById: viewEntries,
            declaredExecution: { daemonActions: true, contributionPoints: false },
        };
        if (sourceRun) {
            await installViewAppPackage(viewEntries);
        } else {
            await prepareViewAppPackage();
            installBundledPluginUiDeclarationsForTest([{
                ...await projectBundledPluginUiFirstPaintDeclaration(declaration),
                loadDeclaration: async () => declaration,
            }]);
        }
    }
    const accountId = 'widget-viewer';
    const serverIdentityId = 'srv_widget_auto';
    const ids = ['widget-a', 'widget-b'].slice(0, count);
    const machines = ids.map((id, index) => createHydratedPlainMachineFixture({ id, accountId, machine: availability === 'offline'
        ? { active: false, activeAt: 0 } : { activeAt: Date.now() - index } }));
    const rows = machines.map(machine => createPlainMachineRowFixture({ id: machine.id, accountId, machine }));
    const httpMaterializations = {
        availabilityCursor: 1,
        snapshots: ids.map(machineId => ({ serverIdentityId, machineId, materializations: availability === 'missing' ? [] : [PluginMachineMaterializationV1Schema.parse({
            serverIdentityId, machineId, materializationId: `widget-install-${machineId}`, pluginId, version: viewManifest?.version ?? '1.0.0',
            sourceClass: 'localPath', declaredUiEntries: viewEntries,
            portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
        })] })),
    };
    const sqlite = sourceRun ? (() => {
        const selectedMachine = machines[0];
        if (!selectedMachine?.installationId) throw new Error('Expected the SQLite connection’s original Machine installation');
        return sqliteConnectionRows(accountId, serverIdentityId, {
            id: selectedMachine.id, installationId: selectedMachine.installationId, snapshots: httpMaterializations.snapshots,
        });
    })() : null;
    const artifactStore = analytics ? createArtifactStoreBoundary({
        ownerAccountId: () => accountId, encryptionMode: scenario.encrypted ? 'e2ee' : 'plain',
    }) : null;
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, { machines: rows, pluginMaterializations: httpMaterializations });
    const optionActionRequests: string[] = [];
    const secret = 'encrypted' in scenario && scenario.encrypted ? Buffer.alloc(32, 7) : undefined;
    const credentials = secret ? {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        secret: secret.toString('base64url'),
    } : undefined;
    const currentness = secret ? await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret, homeId: serverIdentityId, accountId,
    }) : undefined;
    if (currentness) setSocketInitialCurrentnessBoundary(() => currentness);
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true }, hostedWeb: { enabled: true } },
    } }, capabilities: { serverIdentity: { serverIdentityId } } });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://widget-auto.test', serverIdentityId, accountId,
        credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (analytics && (path === '/v1/features' || path === '/v1/features/authenticated')) return Response.json(features);
            if (currentness && path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (currentness && path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path.includes('action.options.resolve')) optionActionRequests.push(path);
            const fixtureResponse = sqlite?.answer(path, init) ?? artifactStore?.handle(path, init);
            if (fixtureResponse) return fixtureResponse;
            return path === '/v1/machines/read-batch'
                ? createMachineReadBatchResponseFixture(init?.body, id => rows.find(row => row.id === id) ?? null)
                : http.request(url, init);
        } });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    if (analytics) primeServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, snapshot: { status: 'ready', features } });
    if (artifactStore) {
        const artifacts = await captureLazyActionAccountContext(lifetime.scope.serverId);
        try {
            // The Machine projection cases use a saved collector View. The source-run
            // case exercises database placement through the real Workbench collections.
            const content = encodeAnalyticsViewArtifact({ title: 'Recent orders',
                source: sqlite ? { kind: 'database-query', savedQuery: sqlite.savedQuery } : {
                    kind: 'product-analytics', collectorMachineId: ids[0],
                    query: { operation: 'breakdown', input: {
                        serverId: lifetime.scope.serverId, environmentId: 'orders-environment', since: 0, until: 3_600_000,
                        dimension: { kind: 'path' }, limit: 10,
                    } },
                },
                presentation: sqlite ? { kind: 'table' } : { kind: 'chart', measure: 'events' },
            });
            await artifacts.createArtifactDocument({ artifactId, ...content });
            // Placement can read the definition before the Machine refuses its document to the other Board owner.
            await artifacts.createArtifactDocument({ artifactId: excludedArtifactId, ...content });
        } finally {
            artifacts.dispose();
        }
    }
    const surface = { pluginId, localId: analytics ? ANALYTICS_VIEW_WIDGET_ID : 'latest' };
    const contributionProtocol = { id: 'widget-details', version: 1 } as const;
    const pointDeclarations = targeted ? definePlugin({ id: pluginId, version: '1.0.0', contributionPoints: {
        details: defineContributionProtocol({ ...contributionProtocol,
            descriptor: defineProtocolObject({ label: defineProtocolString() }, { policy: 'closed' }),
            operations: { setup: { required: true, input: { kind: 'contributorDefined' },
                resultSchema: defineProtocolObject({}, { policy: 'closed' }), action: { surfaces: ['plugin'], dangerLevel: 'safe' } } },
            surfaces: { detail: { required: true, presentation: 'content', inputSchema: defineProtocolObject({}, { policy: 'closed' }) } },
        }).point(),
    } }).manifest.contributes : {};
    const widgetPlugin = (version = viewManifest?.version ?? '1.0.0') => ({ includeAvailability: analytics,
        manifest: createPluginManifestV2Fixture({ id: pluginId, version, contributes: { ...pointDeclarations,
            ...(viewManifest ? { ui: viewManifest.contributes.ui } : {}),
            actions: viewManifest?.contributes.actions
                ?? [{ id: 'list', title: 'List entries', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' } }],
            resources: viewManifest?.contributes.resources ?? [{ id: 'latest', source: 'dynamic', kind: 'config',
                scope: 'global', contentType: 'text/plain' }],
        } }), files: {
            // The View's own translation files travel with its package.
            ...Object.fromEntries((viewManifest?.contributes.resources ?? []).flatMap(resource =>
                resource.source !== 'dynamic' && 'path' in resource ? [[resource.path, '{}']] : [])),
            'daemon.mjs': analytics
            ? `export function activate(api) {
                ${viewManifest!.contributes.actions?.map(action => `api.actions.register(${JSON.stringify(action.id)}, () => ({}));`).join('\n')}
                api.resources.registerDynamicResource('${ANALYTICS_VIEW_DETAIL_RESOURCE_ID}', {
                    read: () => { throw new Error('A widget never reads the detail page'); },
                    observe: () => ({ dispose() {} }),
                });
                api.resources.registerDynamicResource('${ANALYTICS_VIEW_DOCUMENT_ID}', {
                    read({ context }) {
                        if (context.launchInput?.artifactId !== '${artifactId}') throw new Error('Expected the saved View binding');
                        return JSON.stringify({ version: 1, root: { kind: 'text', text: 'Recent orders row' } });
                    },
                    observe: () => ({ dispose() {} }),
                });
            }`
            : "export function activate(api) { api.actions.register('list', () => ({ entries: ['latest'] })); }" } });
    const daemon = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [
        widgetPlugin(),
        ...(targeted ? [{ manifest: createPluginManifestV2Fixture({ id: 'acme.widget-detail', contributes: {
            actions: [{ id: 'setup', title: 'Setup detail', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe',
                execution: { target: 'daemon' }, inputSchema: { type: 'object', additionalProperties: false },
                resultSchema: { type: 'object', additionalProperties: false } }],
            ui: { renderers: [{ id: 'detail-body', kind: 'declarative', root: { kind: 'text', text: 'Widget detail' } }] },
            targetedPluginContributions: [{ id: 'detail', target: { pluginId, pointId: 'details' }, protocol: contributionProtocol,
                descriptor: { label: 'Detail' }, operations: { setup: 'setup' }, surfaces: { detail: { renderer: 'detail-body' } } }],
        } }), files: { 'daemon.mjs': "export function activate(api) { api.actions.register('setup', () => ({})); }" } }] : []),
        { manifest: createPluginManifestV2Fixture({ id: 'acme.unrelated-widget', contributes: {
            actions: [{ id: 'unrelated', title: 'Unrelated', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' } }],
            scmBackends: [{ id: 'vcs', title: 'Unrelated SCM', kind: 'acme', capabilities: ['detect'] }],
        } }), files: { 'daemon.mjs': 'export function activate() { throw new Error("Unrelated widget must stay cold"); }' } },
    ] });
    let replacement: typeof daemon | undefined;
    let replacementOccurrenceId: string | undefined;
    let replacementAccount: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let currentRegistry = daemon.registry;
    const materializationId = daemon.registry.contributes.materializationIdsByPluginId?.[pluginId];
    if (analytics && !materializationId) throw new Error('Expected the installed View materialization');
    if (materializationId && analytics) {
        for (const snapshot of httpMaterializations.snapshots) {
            snapshot.materializations = snapshot.materializations.map(row => ({ ...row, materializationId }));
        }
    }
    const sourceCustody = daemon.registry.readPluginSourceCustody?.(pluginId);
    const occurrenceId = daemon.registry.readPluginOccurrenceId?.(pluginId);
    if (!sourceCustody || !occurrenceId) throw new Error('Expected admitted widget source authority');
    const handlers = new Map<string, RpcHandler>();
    registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
        resolveRuntimeRegistry: async () => currentRegistry,
        resolveInstalledPackages: () => readInstalledPluginCatalog({ happyHomeDir: daemon.happyHomeDir }),
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId, machineId: ids[0]! }),
    });
    const buildUnion = (registry: typeof daemon.registry, version = viewManifest?.version ?? '1.0.0') => {
        const sourceCustody = registry.readPluginSourceCustody?.(pluginId);
        const occurrenceId = registry.readPluginOccurrenceId?.(pluginId);
        if (!sourceCustody || !occurrenceId) throw new Error('Expected admitted widget source authority');
        const members = ids.map(machineId => {
            const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
                sourceRef: { machineId, pluginId, sourceCustody } });
            const projection = widgetProjectionOf([{ ...surface, target: target === 'project' ? 'project' : 'app', occurrenceId,
                ...(contributedOnly ? {} : { resources: [surface] }) }], {
                [pluginId]: { id: pluginId, displayName: 'Latest entries', version, enabled: true,
                    source: { kind: 'localPath', locator: 'widget-auto-root' }, sourceCustody, executionOrigin, occurrenceId,
                    declaresContributionPoints: targeted, ...(analytics ? { resourceDeclarationsComplete: true } : {}) },
            });
            // The committed shell catalog supplies declarations/identities. Mounted
            // authority still has to arrive through the real selected RPC below.
            const declarations = buildPluginMountedActionsProjectionV2({ registry: registry.contributes,
                generation: 1, actions: [{ pluginId, localId: 'list' }],
                pluginExecutionOriginsByPluginId: { [pluginId]: executionOrigin } });
            const actionsById = delayed ? Object.fromEntries(Object.entries(declarations.actionsById)
                .map(([id, action]) => [id, { ...action, available: false }])) : declarations.actionsById;
            const entryId = `surfacePlacement:${pluginId}:${surface.localId}`;
            const entry = projection.surfacePlacementsById[entryId]!;
            return { machineId, serverId: lifetime.scope.serverId, serverIdentityId, phase: 'current' as const, interactionEnabled: true,
                projection: { ...projection, actionsById,
                    resourcesById: buildResourcesById(registry.contributes, [], { [pluginId]: executionOrigin }),
                    surfacePlacementsById: { ...projection.surfacePlacementsById, [entryId]: {
                        ...entry, executionOrigin, runtime: { resourceCapability: analytics
                            ? registry.getPluginUiResourceCapability?.(pluginId) : contributedOnly ? undefined : { readable: true, dynamic: false } },
                        ...(target === 'project' ? { availability: { ...entry.availability,
                            when: { fact: 'project.repository.kind', operator: 'equals' as const, value: 'github' } } } : {}),
                        renderer: { kind: 'hostedHtml', contributionId: entry.binding.renderer.localId, source: artifactHtmlBundleFromBodyV1('<p>Latest entries</p>'),
                            requiredHostMethods: contributedOnly ? ['executeAction'] : ['readResource', 'executeAction'] },
                    } } } };
        });
        const union = unionPluginUiProjections(members, new Map([[pluginId, PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
            sourceRef: { machineId: ids[0], pluginId, sourceCustody } })]]));
        const projection = union.pluginUiProjection!;
        if (delayed) {
            // The pending row declares the Action before a Machine has supplied its executable occurrence.
            const actionsById = Object.fromEntries(Object.entries(projection.actionsById)
                .map(([id, { occurrenceId: _occurrenceId, executionOrigin: _executionOrigin, hostOrigin: _hostOrigin,
                    hostSupplies: _hostSupplies, ...declaration }]) => [id, declaration]));
            return { members, union: { ...union, pluginUiProjection: { ...projection, actionsById } } };
        }
        return { members, union };
    };
    const { members, union } = buildUnion(daemon.registry);
    let projection = union.pluginUiProjection!;
    const candidates = createPluginUiExecutionOriginCandidatePublication();
    candidates.publish(projection, members, [pluginId]);
    const releaseProjection = analytics ? () => {} : publishCommittedAppShellPluginUiProjection(() => projection,
        id => candidates.getSnapshot().get(id) ?? null);
    await publishMachineInventoryForTest(lifetime.scope, machines);
    storage.setState({ settings: { ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture({})} });
    rpc.mockReset();
    const selectedRead = createDeferred<void>();
    const viewProjection = createDeferred<void>();
    const selectedSignals: AbortSignal[] = [];
    let effects = 0;
    const resourceResponse = DaemonPluginUiResourceReadResponseSchema.parse({
        ok: true, resource: surface, kind: 'asset',
        contentType: 'text/plain', digest: `sha256:${'0'.repeat(64)}`,
        bytesBase64: Buffer.from('Loaded latest entries').toString('base64'),
    });
    const discoveryManifests = new Map<string, ReturnType<typeof DaemonProjectionDeferredSectionsResponseSchema.parse>>();
    const discoveryPages: string[] = [];
    const expectBoundedDiscovery = () => {
        expect(rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            && !request.payload?.selection && request.payload?.deferredSections !== true)).toHaveLength(0);
        // Healthy discovery acquires each demanded page once per Machine and
        // projection publication, regardless of mounted Action preparation.
        expect(new Set(discoveryPages).size).toBe(discoveryPages.length);
    };
    rpc.mockImplementation(async (request: { machineId: string; method: string; payload?: Record<string, unknown>; onIssued?: () => void; signal?: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const payload = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
            if (!payload.selection) {
                // Bare full inventory stays parked. Presented UI can negotiate
                // the real daemon manifest and acquire only its UI sections.
                if (payload.deferredSections !== true) return new Promise<never>(() => {});
                if (payload.sectionRead) {
                    const manifest = discoveryManifests.get(request.machineId);
                    if (!manifest) throw new Error('UI discovery must negotiate its manifest before reading sections');
                    discoveryPages.push(JSON.stringify([request.machineId, manifest.projectionDigest,
                        payload.sectionRead.digest, payload.sectionRead.offset]));
                }
                // A current Action can also arrive through the sectioned Machine projection:
                // in its first answer for what the page demands, or in a later section read.
                if (delayed) await selectedRead.promise;
                if (analytics && availability === 'online') await viewProjection.promise;
                const response = await handlers.get(request.method)!({ machineId: request.machineId, ...payload });
                if (!payload.sectionRead) {
                    const manifest = DaemonProjectionDeferredSectionsResponseSchema.safeParse(response);
                    if (manifest.success) discoveryManifests.set(request.machineId, manifest.data);
                }
                return response;
            }
            if (payload.selection !== 'mountedActions') throw new Error(`Unexpected widget projection selection: ${payload.selection}`);
            if (request.signal) selectedSignals.push(request.signal);
            const response = await handlers.get(request.method)!({ machineId: ids[0]!, ...payload });
            if (targeted) {
                expect(payload.callers).toEqual(expect.arrayContaining([expect.objectContaining({ pluginId: 'acme.widget-detail' })]));
                expect(payload.actions).toEqual(expect.arrayContaining([{ pluginId: 'acme.widget-detail', localId: 'setup' }]));
                expect(response).toMatchObject({ projection: { actionsById: { 'acme.widget-detail/setup': {
                    id: 'setup', pluginId: 'acme.widget-detail', occurrenceId: daemon.registry.readPluginOccurrenceId?.('acme.widget-detail'),
                } } } });
            }
            if (delayed) await selectedRead.promise;
            return response;
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
            const response = DaemonPluginUiTargetedContributionsReadResponseSchema.parse(
                await handlers.get(request.method)!({ machineId: ids[0]!, ...request.payload }));
            if (targeted) expect(response).toMatchObject({ status: 'current', targetedContributions: { points: [{
                pointId: 'details', protocols: [{ contributions: [{ contributor: { pluginId: 'acme.widget-detail' },
                    descriptor: { label: 'Detail' } }] }],
            }] }, targetedSurfaceMounts: [{ contributor: { pluginId: 'acme.widget-detail' },
                contributorTargetedContributions: { target: { pluginId: 'acme.widget-detail' } } }] });
            return response;
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            request.onIssued?.();
            effects++;
            return { ok: true, result: { entries: ['latest'] } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ && !analytics) return resourceResponse;
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ && analytics) {
            const payload = DaemonPluginUiResourceReadRequestSchema.parse({ machineId: request.machineId, ...request.payload });
            if ('callerPluginId' in payload && payload.resource.localId === ANALYTICS_VIEW_DOCUMENT_ID
                && payload.context?.kind === 'surface') {
                // Model the Machine boundary: the saved query returns rows and a View
                // the viewer cannot read returns the existing artifact-access refusal.
                if (payload.context.launchInput?.artifactId !== artifactId) {
                    return DaemonPluginUiResourceReadResponseSchema.parse({ ok: false, code: 'analytics_view_not_found', reason: 'not_found' });
                }
                const bytes = Buffer.from(JSON.stringify({ version: 1, root: { kind: 'text', text: 'Recent orders row' } }));
                return DaemonPluginUiResourceReadResponseSchema.parse({ ok: true, resource: payload.resource, kind: 'config',
                    contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
                    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, bytesBase64: bytes.toString('base64') });
            }
        }
        if (analytics && handlers.has(request.method)) return handlers.get(request.method)!({ machineId: request.machineId, ...request.payload });
        throw new Error(`Unexpected widget RPC: ${request.method}`);
    });
    let runtime = { ...union, pluginBrowserProjection: null, platform: 'web' as const, accountLifetime: lifetime };
    const definition = { kind: 'installed' as const, surface };
    const checkout = { serverId: lifetime.scope.serverId, id: 'project-checkout', machineId: ids[0]!, rootPath: '/project', createdAtMs: 0,
        repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/project' } };
    const projectContext = target === 'project' ? readProjectWidgetAreaContextV1({ serverId: lifetime.scope.serverId,
        projectRef: checkout, activeCheckout: checkout, authority: lifetime }) : undefined;
    const owner = analytics ? { kind: 'workBoard' as const, boardId: 'orders-board' }
        : projectContext ? { kind: 'project' as const, projectId: projectContext.target!.projectKey } : { kind: 'home' as const };
    const renderWidget = (savedArtifactId = artifactId) => {
        const instance = { v: 1 as const, id: 'latest-copy', definition,
            bindings: analytics ? { artifactId: { kind: 'value' as const, value: savedArtifactId } } : {} };
        const descriptor = readWidgetDescriptor(projection, definition);
        const appRuntime = { ...runtime, pluginUiProjection: projection };
        const scope = { ...lifetime.scope, owner };
        const placementScope = savedArtifactId === excludedArtifactId ? { ...scope, accountId: 'other-board-owner' } : scope;
        return <InjectedAuthProvider credentials={connection.credentials}>{analytics ? (
            <AppShellPluginUiProjectionProvider>
                <BoardCard boardId="orders-board" placement={{ kind: 'widget', ref: { surface: placementScope, instanceId: instance.id }, instance, size: 'full' }}
                    scope={scope} admittedViewer={lifetime.scope} size="full" index={0} count={1}
                    dispatch={async () => { throw new Error('Viewing the card must not write the Board'); }} active testID="widget-auto" />
            </AppShellPluginUiProjectionProvider>
        ) : <WidgetSurface scope={scope} instance={instance} descriptor={descriptor}
            providedContext={{}} projectContext={projectContext} appRuntime={appRuntime} recordRevision="latest:1" presentation="content" testID="widget-auto" />}
        </InjectedAuthProvider>;
    };
    const screen = await renderScreen(renderWidget());
    try {
        if (availability !== 'missing') {
            await vi.waitFor(() => expect(readPluginAccountAvailability(lifetime.scope).readInstalledPlugins()).toMatchObject({
                kind: 'available', plugins: [expect.objectContaining({ pluginId })],
            }));
        }
        await flushHookEffects();
        if (analytics) {
            const documentReads = () => rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ
                && request.payload?.resource?.localId === ANALYTICS_VIEW_DOCUMENT_ID).map(([request]) => request);
            if (availability !== 'online') {
                await vi.waitFor(() => expect(screen.getTextContent()).toMatch(availability === 'offline'
                    ? / is offline/ : /None of your machines runs Data Views/));
                expect(documentReads()).toHaveLength(0);
                return;
            }
            await vi.waitFor(() => expect(screen.tree.root.findAllByType(PluginSurfaceHost), screen.getTextContent()).toHaveLength(1));
            await vi.waitFor(() => expect(rpc.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                payload: expect.objectContaining({ deferredSections: true }),
            })));
            const loading = screen.findByTestId('plugin-surface-unavailable-diagnostic-plugin_execution_origin_pending');
            viewProjection.resolve();
            expect(loading, 'The Board card shows loading while its computer is being resolved').toBeTruthy();
            await vi.waitFor(() => {
                expect(documentReads()).toContainEqual(expect.objectContaining({
                    machineId: ids[0],
                    payload: expect.objectContaining({ resource: { pluginId, localId: ANALYTICS_VIEW_DOCUMENT_ID },
                        context: expect.objectContaining({ kind: 'surface', launchInput: { artifactId } }) }),
                }));
                expect(screen.getTextContent()).toContain('Recent orders row');
                if (sqlite) expect(sqlite.readCollections).toEqual(new Set([
                    SAVED_DATABASE_QUERY_COLLECTION_ID_V1, DATABASE_CONNECTION_COLLECTION_ID_V1,
                ]));
            });
            // A shown widget reads its own document only: neither the choices of its editor nor the detail page.
            const optionReads = () => rpc.mock.calls.map(([request]) => request).filter(request =>
                request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ && request.payload?.resource?.localId === ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
            expect(optionReads()).toHaveLength(0);
            expect(optionActionRequests).toHaveLength(0);
            await screen.update(renderWidget(excludedArtifactId));
            await vi.waitFor(() => {
                expect(rpc.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
                    method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ,
                    payload: expect.objectContaining({ resource: { pluginId, localId: ANALYTICS_VIEW_DOCUMENT_ID },
                        context: expect.objectContaining({ launchInput: { artifactId: excludedArtifactId } }) }),
                }));
                expect(screen.findByTestId('plugin-declarative-document-source-status:unavailable')).not.toBeNull();
                expect(screen.getTextContent()).not.toContain('Recent orders row');
            });
            expect(optionReads()).toHaveLength(0);
            expect(optionActionRequests).toHaveLength(0);
            return;
        }
        expect(screen.tree.root.findAllByType(PluginHostedWebPane), JSON.stringify(screen.tree.root.findAll(node => node.props.diagnosticCode)
            .map(node => node.props.diagnosticCode)) + screen.getTextContent()).toHaveLength(1);
        if (contributedOnly) {
            // The Machine choice is worth its room on a glance only when there is another one to choose.
            const chips = () => screen.findAllByTestId('plugin-surface-execution.chip').length > 0;
            if (count > 1) await vi.waitFor(() => expect(chips()).toBe(true));
            else { await flushHookEffects(); expect(chips()).toBe(false); }
            return;
        }
        const pane = screen.tree.root.findByType(PluginHostedWebPane);
        let props = pane.props as React.ComponentProps<typeof PluginHostedWebPane>;
        if (!props.hostApi || !props.surfaceContext) throw new Error('Widget must expose its admitted host facade');
        expectBoundedDiscovery();
        const pointReads = rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ);
        if (targeted) expect(pointReads.length).toBeGreaterThan(0);
        else expect(pointReads).toHaveLength(0);
        if (projectContext) expect(props.canonicalHostApi?.target).toEqual({
            ...projectContext.target, installationId: machines[0]!.installationId, checkoutMachineName: 'tester.local',
        });
        const invocationAbort = new AbortController();
        const invoke = () => props.hostApi!.handleRequest({ version: 1, requestId: 'latest-action',
            surface: props.surfaceContext!, method: 'executeAction', payload: { action: 'list', input: {} } }, { signal: invocationAbort.signal });
        let actionResult: ReturnType<typeof invoke> | undefined;
        if (delayed) {
            await vi.waitFor(() => expect(selectedSignals.length, JSON.stringify(rpc.mock.calls.map(([request]) => ({
                method: request.method, selection: request.payload?.selection,
            })))).toBeGreaterThan(0));
            actionResult = invoke();
            await flushHookEffects();
            expect(effects).toBe(0);
            const oldProps = props;
            if (retirement === 'request') invocationAbort.abort();
            if (retirement === 'unmount') await screen.unmount();
            if (retirement === 'account') replacementAccount = await restoreServerAccountForTest({
                serverUrl: 'https://widget-auto.test', serverIdentityId, accountId: 'replacement-widget-viewer',
                request: createHomeHubArtifactHttpBoundary('replacement-widget-viewer').request,
            });
            if (retirement === 'occurrence') {
                replacement = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: daemon.happyHomeDir,
                    controller: daemon.controller, coldStart: true, plugins: [{ ...widgetPlugin('2.0.0'), replaceExisting: true }] });
                currentRegistry = replacement.registry;
                replacementOccurrenceId = currentRegistry.readPluginOccurrenceId?.(pluginId) ?? undefined;
                if (!replacementOccurrenceId) throw new Error('Expected replacement widget source authority');
                const { union: replacementUnion, members: replacementMembers } = buildUnion(currentRegistry, '2.0.0');
                projection = replacementUnion.pluginUiProjection!;
                runtime = { ...runtime, ...replacementUnion };
                candidates.publish(projection, replacementMembers, [pluginId]);
                await screen.update(renderWidget());
            }
            if (retirement !== 'none') {
                expect(selectedSignals[0]!.aborted).toBe(retirement !== 'request');
                await act(async () => { selectedRead.resolve(); });
                await flushHookEffects();
                expect(await actionResult).toMatchObject({ code: expect.stringMatching(/^(unavailable|stale_surface)$/) });
                if (retirement !== 'request') expect(await oldProps.hostApi!.handleRequest({ version: 1, requestId: 'retired-action',
                    surface: oldProps.surfaceContext!, method: 'executeAction', payload: { action: 'list', input: {} } }))
                    .toMatchObject({ code: expect.stringMatching(/^(unavailable|stale_surface)$/) });
                expect(effects).toBe(0);
                if (retirement === 'occurrence') {
                    const nextProps = screen.tree.root.findByType(PluginHostedWebPane).props as typeof props;
                    expect(await nextProps.hostApi!.handleRequest({ version: 1, requestId: 'replacement-action',
                        surface: nextProps.surfaceContext!, method: 'executeAction', payload: { action: 'list', input: {} } }))
                        .toEqual({ entries: ['latest'] });
                    expect(effects).toBe(1);
                    const executions = rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
                    expect(executions.at(-1)?.[0]).toMatchObject({
                        payload: { expectedContributorOccurrenceId: replacementOccurrenceId,
                            invocation: { kind: 'mountedPluginSurface', mountedBinding: { occurrenceId: replacementOccurrenceId } } },
                    });
                }
                expectBoundedDiscovery();
                return;
            }
            await act(async () => { selectedRead.resolve(); });
            await flushHookEffects();
            props = screen.tree.root.findByType(PluginHostedWebPane).props as typeof props;
            expect(oldProps.mountLifetime.isCurrent(), 'the waiting Action still belongs to the mounted widget').toBe(true);
        }
        expect(await (actionResult ?? invoke())).toEqual({ entries: ['latest'] });
        const response = await props.hostApi.handleRequest({ version: 1, requestId: 'latest-read',
            surface: props.surfaceContext, method: 'readResource', payload: { resource: { pluginId, localId: 'latest' } } });
        const declaredResource = projection.resourcesById[`${pluginId}/latest`];
        expect(response, JSON.stringify({
            resourceRequests: rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)
                .map(([request]) => ({ machineId: request.machineId, payload: request.payload })),
            resourceStorePresent: Boolean(Reflect.get(props.mountLifetime, 'resourceStore')),
            resourceContext: Reflect.get(props, 'resourceContext') ?? null,
            surfaceResourceScope: props.surfaceContext.resourceScope,
            sourceDescriptorRuntime: projection.surfacePlacementsById[`surfacePlacement:${pluginId}:latest`]?.runtime,
            declaredResource: declaredResource && { id: declaredResource.id, pluginId: declaredResource.pluginId,
                occurrenceId: declaredResource.occurrenceId, scope: declaredResource.scope },
        })).toMatchObject({ contentType: 'text/plain', bytesBase64: Buffer.from('Loaded latest entries').toString('base64') });
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'widget-a',
            payload: expect.objectContaining({ expectedCallerOccurrenceId: occurrenceId }) }));
        expect(effects).toBe(1);
        expect(daemon.registry.activatedPluginIds.size).toBe(0);
        expectBoundedDiscovery();
    } finally { selectedRead.resolve(); await screen.unmount(); releaseProjection(); await replacementAccount?.dispose(); await connection.dispose();
        invalidateDaemonContributionRegistryProjectionCache(); await replacement?.dispose(); await daemon.dispose(); }
});
