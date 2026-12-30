import * as React from 'react';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonPluginUiResourceReadRequestSchema, DaemonPluginUiResourceReadResponseSchema,
    DaemonPluginUiTargetedContributionsReadResponseSchema, DaemonProjectionDeferredSectionsResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginMachineMaterializationV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDocumentContentTypeV1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { act, renderScreen, flushHookEffects, standardCleanup, createDeferred } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPluginUiExecutionOriginCandidatePublication, unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { storage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { AppShellPluginUiProjectionProvider, useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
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
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';
import { projectBundledPluginUiFirstPaintDeclaration } from '../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';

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
    if (viewManifest && viewEntries && !sourceRun) {
        const declaration = {
            pluginId, pluginVersion: viewManifest.version, displayName: 'Analytics Views',
            packageName: '@happier-dev/plugins-analytics-views', normalizedManifest: viewManifest,
            entriesById: viewEntries,
            declaredExecution: { daemonActions: true, contributionPoints: false },
        };
        installBundledPluginUiDeclarationsForTest([{
            ...await projectBundledPluginUiFirstPaintDeclaration(declaration),
            loadDeclaration: async () => declaration,
        }]);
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
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, { machines: rows, pluginMaterializations: httpMaterializations });
    const optionActionRequests: string[] = [];
    const credentials = 'encrypted' in scenario && scenario.encrypted ? {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        secret: Buffer.alloc(32, 7).toString('base64url'),
    } : undefined;
    const currentness = credentials ? createAccountEncryptionCurrentnessFixtureForCredentials(credentials) : undefined;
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
            return path === '/v1/machines/read-batch'
                ? createMachineReadBatchResponseFixture(init?.body, id => rows.find(row => row.id === id) ?? null)
                : http.request(url, init);
        } });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    if (analytics) primeServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, snapshot: { status: 'ready', features } });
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
    function BoardCard(props: Omit<React.ComponentProps<typeof BoardWidgetCard>, 'descriptor'>) {
        const { pluginUiProjection } = useAppShellPluginUiProjectionCurrentness();
        return <BoardWidgetCard {...props} descriptor={readWidgetDescriptor(pluginUiProjection, props.placement.instance.definition)} />;
    }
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
