import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cpus, loadavg, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DaemonContributionRegistryProjectionDescribeResponseSchema,
    DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema,
    DaemonPluginUiArtifactBytesReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
    verifyPluginUiArtifactFileSetIntegrityV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui/uiArtifactsManifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ScmStatusSnapshotResponse } from '@happier-dev/protocol/scm';
import { readDeclaredConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeSelectionV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { RpcHandler } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveDefaultScmBackendRegistry } from '@/scm/scmBackendCatalog';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { runScmRoute } from '@/scm/rpc/dispatch';
import { GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH, GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH } from '@/plugins/install/ui/generatedArtifacts';
import { resolveContainedPluginResourcePath } from '@/plugins/projection/resources/package/resolve';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import {
    invalidateDaemonContributionRegistryProjectionCache,
    registerDaemonContributionRegistryProjectionHandler,
    readDaemonPluginUiArtifactBytes,
} from './daemonContributionRegistryProjection';

describe('bundled daemon contribution describe cost', () => {
    it('preserves mounted Action executable artifacts and request locale through the registered handler', async () => {
        const pluginId = 'acme.mounted-copy';
        const locales = ['en', 'fr', 'de', 'es', 'it', 'ja', 'ko', 'pt', 'ru', 'zh'];
        const artifactSource = Buffer.from('exports.activate = () => ({});');
        const entry = 'react-native/view/entry.cjs.bundle';
        const artifact = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'view', tier: 'reactNative', entry,
            files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(artifactSource),
                byteSize: Buffer.byteLength(artifactSource) }],
            digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes: artifactSource }]),
            builtWith: { bundler: 'esbuild', version: '0.25.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0',
        });
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{
            manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
                actions: [{ id: 'select-view', title: 'Select view', dangerLevel: 'safe', scopes: ['global'],
                    surfaces: ['ui'], placementBindings: [], execution: { target: 'client', platforms: ['web'],
                        client: { artifactId: 'view', exportName: 'activate' } } }],
                ui: {
                    translations: locales.map(locale => ({ locale, messages: { greeting: `${locale}:${'x'.repeat(2048)}` } })),
                },
            } }), files: {
                'daemon.mjs': 'export function activate() { throw new Error("Projection must stay cold"); }',
                [GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH]: JSON.stringify({ version: 2, entries: [artifact] }),
                [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${entry}`]: artifactSource,
            },
        }] });
        try {
            let serverFeatureReads = 0;
            const rpc = new RpcHandlerManager({ scopePrefix: 'machine-copy', encryptionMode: 'plain', logger: () => {} });
            registerDaemonContributionRegistryProjectionHandler(rpc, {
                resolveRuntimeRegistry: async () => fixture.registry, resolveGeneration: async () => 1,
                resolveInstalledPackages: async () => [],
                resolveServerFeaturesSnapshot: () => { serverFeatureReads += 1; return undefined; },
                resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_mounted_copy', machineId: 'machine-copy' }),
            });
            const reply = await rpc.invokeLocal(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
                machineId: 'machine-copy', selection: 'mountedActions', locale: 'fr', actions: [], callers: [{
                    pluginId, occurrenceId: fixture.registry.readPluginOccurrenceId!(pluginId),
                    sourceCustody: fixture.registry.readPluginSourceCustody!(pluginId),
                }],
            });
            const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(reply);
            const family = response.projection.familiesById.pluginUi;
            const translation = family?.family === 'pluginUi' ? family.entriesById[`translations:${pluginId}`] : undefined;
            expect(Object.keys(translation && 'bundles' in translation ? translation.bundles ?? {} : {}).sort()).toEqual(['en', 'fr']);
            expect(response.projection.actionsById[`${pluginId}/select-view`]?.executionOrigin)
                .toMatchObject({ serverIdentityId: 'srv_mounted_copy' });
            expect(family?.entriesById[`reactNativeBundle:${pluginId}:select-view`]).toMatchObject({
                generatedOwnerKind: 'clientContribution', artifactGraph: artifact,
                occurrenceId: response.projection.actionsById[`${pluginId}/select-view`]?.occurrenceId,
                executionOrigin: response.projection.actionsById[`${pluginId}/select-view`]?.executionOrigin,
                runtime: { state: 'loadable', cacheIdentity: { artifactDigest: artifact.digest } },
            });
            expect(fixture.registry.activatedPluginIds.size).toBe(0);
            expect(serverFeatureReads).toBe(0);
        } finally { await fixture.dispose(); }
    });
    it('measures cross-Machine section sharing for real bundled describes', async () => {
        const registry = getResolvedContributionRegistry();
        const responses: unknown[] = [];
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        try {
            for (let index = 0; index < 3; index += 1) {
                const happyHomeDir = await mkdtemp(join(tmpdir(), 'gi-section-sharing-'));
                const runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes: registry, generation: 1,
                    resolveServerFeaturesSnapshot: () => undefined,
                    resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development',
                        registeredRootId: `machine-${index}:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
                });
                const rpc = new RpcHandlerManager({ scopePrefix: `machine-${index}`, encryptionMode: 'plain', logger: () => {} });
                registerDaemonContributionRegistryProjectionHandler(rpc, {
                    resolveRuntimeRegistry: async () => runtime, resolveGeneration: async () => 1,
                    resolveInstalledPackages: async () => [], resolveServerFeaturesSnapshot: () => undefined,
                    resolvePluginProjectionExecutionOriginContext: async () => ({ serverIdentityId: 'srv_sharing', machineId: `machine-${index}` }),
                });
                responses.push(await rpc.invokeLocal(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                    { machineId: `machine-${index}`, locale: 'en' }));
            }
            const byteSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? 'null');
            const differences: Record<string, number> = {};
            const walk = (a: unknown, b: unknown, field: string): void => {
                if (JSON.stringify(a) === JSON.stringify(b)) return;
                if (a && b && typeof a === 'object' && typeof b === 'object') {
                    for (const [key, value] of Object.entries(a)) {
                        walk(value, (b as Record<string, unknown>)[key], key);
                    }
                } else differences[field] = (differences[field] ?? 0) + byteSize(a);
            };
            walk(responses[0], responses[1], 'response');
            const machineFields = new Set(['executionOrigin', 'contributorTargetedContributions', 'availability', 'available',
                'authorization', 'occurrenceId', 'sourceCustody', 'projectionGeneration', 'generation', 'diagnostics',
                'contributionIntrospection', 'targetGeneration', 'desiredGeneration']);
            const sections = (response: unknown) => {
                const parsed = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(response);
                const selected: Record<string, unknown> = { ...parsed.projection,
                    ...parsed.projection.familiesById, composerSurfaceCatalog: parsed.composerSurfaceCatalog,
                    automationEligibleEvents: parsed.automationEligibleEvents };
                delete selected.familiesById;
                return Object.fromEntries(Object.entries(selected).filter(([key]) => !machineFields.has(key))
                    .map(([key, value]) => [key, JSON.stringify(value, (key, value) => machineFields.has(key) ? undefined : value)]));
            };
            const a = sections(responses[0]);
            const b = sections(responses[1]);
            const sharedSections = Object.entries(a).filter(([key, body]) => body === b[key]);
            const sharedBytes = sharedSections.reduce((total, [, body]) => total + Buffer.byteLength(body ?? ''), 0);
            console.info('SECTION_SHARING_MEASUREMENT', JSON.stringify({ bytes: responses.map(byteSize), differences,
                sharedBytes, sharedRatio: sharedBytes / byteSize(responses[0]),
                sections: sharedSections.map(([key, body]) => [key, Buffer.byteLength(body ?? '')]) }));
            expect(sharedBytes / byteSize(responses[0])).toBeGreaterThan(0.5);
        } finally { clock.mockRestore(); }
    }, 120_000);
    it('keeps authored SCM declarations cold through full describe and acquires native registrations only for an operation', async () => {
        const pluginId = 'acme.cold-scm';
        const failedPluginId = 'acme.failed-scm';
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{
            manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
                scmBackends: [{ id: 'stacked', title: 'Authored SCM', description: 'Cold backend metadata',
                    kind: 'acme', capabilities: ['detect', 'status'], metadata: { routing: 'stacked' } }],
                scmHostingProviders: [{ id: 'forge', title: 'Authored Forge', kind: 'acme', capabilities: ['detect'] }],
            } }),
            files: { 'daemon.mjs': `export function activate(api) {
                api.scm.registerHostingProvider('forge', { adapter: { routing: {
                    detectRemote: () => ({ id: 'forge', kind: 'acme', displayName: 'Authored Forge',
                        baseUrl: 'https://forge.example', repositoryWebUrl: 'https://forge.example/acme/repo' }),
                    buildCompareUrl: () => null,
                } } });
                api.scm.registerBackend('stacked', { runtime: {
                    repoModes: ['.git'], commands: [], capabilities: {
                        detection: { repository: { support: 'supported' } }, read: { status: { support: 'supported' } },
                        changeSet: { model: 'working-copy', diffAreas: ['pending'] }, commit: {}, remote: {}, branch: {},
                        worktree: {}, lifecycle: {}, hosting: {}, checkpoints: {}, workspaceIntegration: {}, tooling: {}, freshness: {},
                    },
                }, handlers: {
                    detection: { detectRepo: async ({ cwd }) => ({ isRepo: true, rootPath: cwd, mode: '.git' }) },
                    read: { statusSnapshot: async () => ({ success: true, branch: 'authored/main' }) },
                } });
            }` },
        }, {
            manifest: createPluginManifestV2Fixture({ id: failedPluginId, contributes: {
                scmBackends: [{ id: 'broken', title: 'Declared but failed SCM', kind: 'acme', capabilities: ['detect', 'status'] }],
            } }),
            files: { 'daemon.mjs': "export function activate() { throw new Error('authored SCM activation failed'); }" },
        }] });
        const runtime = fixture.registry;
        const retained: { invokeStatus?: () => Promise<ScmStatusSnapshotResponse> } = {};
        try {
            expect(runtime.activatedPluginIds.has(pluginId)).toBe(false);
            expect(runtime.activatedPluginIds.has(failedPluginId)).toBe(false);
            const handlers = new Map<string, RpcHandler>();
            registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                resolveRuntimeRegistry: async () => runtime,
                resolveInstalledPackages: async () => [],
                resolveServerFeaturesSnapshot: () => undefined,
            });
            const handler = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            if (!handler) throw new Error('Expected the full describe handler');
            const describe = async () => DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await handler({ machineId: 'scm-machine' }));
            const cold = await describe();
            expect(cold.projection.familiesById.scmBackends?.entriesById).toMatchObject({
                [`${pluginId}/stacked`]: { displayName: 'Authored SCM', description: 'Cold backend metadata',
                    operations: ['detect', 'status'], metadata: { routing: 'stacked' } },
                [`${failedPluginId}/broken`]: { displayName: 'Declared but failed SCM', operations: ['detect', 'status'] },
            });
            expect(cold.projection.familiesById.scmHostingProviders?.entriesById[`${pluginId}/forge`])
                .toMatchObject({ displayName: 'Authored Forge', operations: ['detect'] });
            // Full discovery still contains the UI/browser families Home consumes.
            expect(cold.projection.familiesById.pluginUi).toBeDefined();
            expect(cold.projection.familiesById.pluginBrowser).toBeDefined();
            expect(runtime.activatedPluginIds.has(pluginId)).toBe(false);
            expect(runtime.activatedPluginIds.has(failedPluginId)).toBe(false);
            expect(runtime.scmBackendsById?.size).toBe(0);
            expect(runtime.scmHostingProvidersById.size).toBe(0);

            const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: runtime });
            const status = (backendId: string) => runScmRoute({
                request: { cwd: fixture.happyHomeDir, backendPreference: { kind: 'prefer', backendId } },
                workingDirectory: fixture.happyHomeDir,
                registry,
                onNonRepository: (): ScmStatusSnapshotResponse => ({ success: false }),
                runWithBackend: async ({ context, selection }) => {
                    if (!selection.backend.statusSnapshot) throw new Error('Expected the authored status operation');
                    retained.invokeStatus = () => selection.backend.statusSnapshot!({ context, request: { cwd: fixture.happyHomeDir } });
                    return await retained.invokeStatus();
                },
            });
            await expect(status(`${pluginId}/stacked`)).resolves.toMatchObject({ success: true, branch: 'authored/main' });
            expect(runtime.activatedPluginIds.has(pluginId)).toBe(true);
            const hosting = createHostScmHostingProviderRuntimeServices({
                contributes: runtime.contributes, scmHostingProvidersById: runtime.scmHostingProvidersById,
                envAllowedNamesByPluginId: runtime.envAllowedNamesByPluginId, managedDependencies: runtime.managedDependencies,
            });
            const hostingRegistry = await hosting.resolveScmHostingProviderRegistry?.();
            expect(hostingRegistry?.detectRemote({ remoteName: 'origin', remoteUrl: 'https://forge.example/acme/repo' }))
                .toMatchObject({ kind: 'resolved', providerId: `${pluginId}/forge` });

            await expect(status(`${failedPluginId}/broken`)).resolves.toMatchObject({ success: false, errorCode: 'BACKEND_UNAVAILABLE' });
            const diagnostics = runtime.pluginDiagnosticsByPluginId[failedPluginId] ?? [];
            expect(diagnostics.length).toBeGreaterThan(0);
            const afterFailure = await describe();
            expect(afterFailure.projection.familiesById.scmBackends?.entriesById[`${failedPluginId}/broken`])
                .toMatchObject({ displayName: 'Declared but failed SCM' });
            expect(afterFailure.projection.diagnostics).toEqual(expect.arrayContaining(diagnostics.map(({ code }) =>
                expect.objectContaining({ plugin: expect.objectContaining({ id: failedPluginId }),
                    data: expect.objectContaining({ code }) }))));
        } finally { await fixture.dispose(); }
        if (!retained.invokeStatus) throw new Error('Expected a retained native SCM operation');
        await expect(retained.invokeStatus()).rejects.toThrow(/no longer active/);
    });

    it('measures the real bundled response and keeps Artifact bytes and Action schemas out of describe', async () => {
        const previousHome = process.env.HAPPIER_HOME_DIR;
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'gi-describe-cost-'));
        process.env.HAPPIER_HOME_DIR = happyHomeDir;
        reloadConfiguration();
        invalidateDaemonContributionRegistryProjectionCache();
        const registry = getResolvedContributionRegistry();
        // Real host admission is required by the bundled SCM contributions;
        // excluding their plugin ids creates an invalid custody fixture.
        const runtime = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir, contributes: registry, generation: 1,
            resolveServerFeaturesSnapshot: () => undefined,
            // Environment registration is the boundary; manifest admission,
            // activation and source-custody propagation remain real.
            resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
                kind: 'development', registeredRootId: `describe-cost:${pluginId}`,
                canonicalRoot: rootPath, observedRevision: 1,
            }),
        });
        // Diagnostic timestamps are supplied by the system clock on every read.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        try {
            let serverFeatureReads = 0;
            let installedPackageReads = 0;
            let executionOriginContextReads = 0;
            let serverIdentityId: string | null = 'srv_cost';
            let blockedCatalogRead: Readonly<{ entered(): void; wait: Promise<void> }> | undefined;
            const blockNextCatalogRead = () => {
                let enterCatalog = () => {};
                let release = () => {};
                const entered = new Promise<void>(resolve => { enterCatalog = resolve; });
                const wait = new Promise<void>(resolve => { release = resolve; });
                blockedCatalogRead = { entered: enterCatalog, wait };
                return { entered, release };
            };
            const rpc = new RpcHandlerManager({ scopePrefix: 'test-machine', encryptionMode: 'plain', logger: () => {} });
            registerDaemonContributionRegistryProjectionHandler(rpc, {
                resolveRuntimeRegistry: async () => runtime,
                resolveGeneration: async () => 1,
                resolveInstalledPackages: async () => {
                    installedPackageReads += 1;
                    const blocked = blockedCatalogRead;
                    blockedCatalogRead = undefined;
                    if (blocked) { blocked.entered(); await blocked.wait; }
                    return [];
                },
                resolvePluginProjectionExecutionOriginContext: async () => {
                    executionOriginContextReads += 1;
                    return serverIdentityId === null ? null : { serverIdentityId, machineId: 'test-machine' };
                },
                // This replaces only the server-features network boundary.
                resolveServerFeaturesSnapshot: async () => { serverFeatureReads += 1; return undefined; },
            });
            const handler = (request: unknown) => rpc.invokeLocal(
                RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, request);
            const readScmRegistrations = () => ({
                backends: [...(runtime.scmBackendsById?.keys() ?? [])],
                hostingProviders: [...runtime.scmHostingProvidersById.keys()],
            });
            const initialScmRegistrations = readScmRegistrations();
            const settingsResponse = await handler({
                machineId: 'test-machine', locale: 'fr-FR', selection: 'settings',
            });
            const settings = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(settingsResponse);
            expect.soft(await handler({ machineId: 'test-machine', locale: 'ja', selection: 'settings',
                reactNativeHostRuntimeIdentity: { platform: 'ios', channel: 'internal', appVersion: '99.0.0' },
            })).toBe(settingsResponse);
            expect(settings.projection).toMatchObject({ installedPackagesById: {}, agentsById: {}, actionsById: {},
                resourcesById: {}, familiesById: {}, diagnostics: [] });
            expect(settings.automationEligibleEvents).toBeUndefined();
            expect(settings.composerSurfaceCatalog).toBeUndefined();
            expect({ serverFeatureReads, installedPackageReads, executionOriginContextReads }).toEqual({
                serverFeatureReads: 0, installedPackageReads: 0, executionOriginContextReads: 0,
            });
            const initialAdmission = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await handler({
                machineId: 'test-machine', locale: 'fr-FR', selection: 'connectedAccountAdmission',
            }));
            expect(initialAdmission.projection).toMatchObject({ agentsById: {}, settingsById: {}, diagnostics: [] });
            expect(initialAdmission.automationEligibleEvents).toBeUndefined();
            expect(initialAdmission.composerSurfaceCatalog).toBeUndefined();
            expect(serverFeatureReads).toBe(0);
            expect(installedPackageReads).toBe(1);
            expect(executionOriginContextReads).toBeGreaterThan(0);
            expect(readScmRegistrations()).toEqual(initialScmRegistrations);
            serverFeatureReads = 0;
            installedPackageReads = 0;
            executionOriginContextReads = 0;
            const fullResponse = await handler({
                machineId: 'test-machine', locale: 'fr-FR', knownProjectionDigest: 'cold-client-digest',
            });
            const full = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(fullResponse);
            const byteSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
            const families = Object.fromEntries(Object.entries(full.projection).map(([id, value]) => [id, byteSize(value)]));
            const familySizes = Object.entries(full.projection.familiesById).map(([id, family]) => {
                const entryFields: Record<string, number> = {};
                for (const entry of Object.values(family.entriesById)) {
                    for (const [field, value] of Object.entries(entry)) {
                        if (value !== undefined) entryFields[field] = (entryFields[field] ?? 0) + byteSize(value);
                    }
                }
                return { id, bytes: byteSize(family), entryFields };
            }).sort((a, b) => b.bytes - a.bytes);
            const largestEntries = Object.entries(full.projection.familiesById).flatMap(([familyId, family]) =>
                Object.entries(family.entriesById).map(([id, entry]) => ({ familyId, id, bytes: byteSize(entry) })))
                .sort((a, b) => b.bytes - a.bytes).slice(0, 20);
            const nestedFieldBytes: Record<string, number> = {};
            const measureNestedFields = (value: unknown): void => {
                if (typeof value !== 'object' || value === null) return;
                for (const [field, child] of Object.entries(value)) {
                    if (child !== undefined && (field === 'executionOrigin' || field === 'contributorTargetedContributions')) {
                        nestedFieldBytes[field] = (nestedFieldBytes[field] ?? 0) + byteSize(child);
                    }
                    measureNestedFields(child);
                }
            };
            measureNestedFields(full);
            console.info(JSON.stringify({ method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                bytes: byteSize(full), families, familySizes, largestEntries, nestedFieldBytes,
                automationEligibleEventsBytes: byteSize(full.automationEligibleEvents ?? null),
                composerSurfaceCatalogBytes: byteSize(full.composerSurfaceCatalog ?? null) }));
            const digest = (response: unknown) => {
                if (typeof response !== 'object' || response === null) throw new Error('Expected a full RPC response');
                const content = Object.fromEntries(Object.entries(response).filter(([field]) => field !== 'projectionDigest'));
                return createHash('sha256').update(JSON.stringify(content)).digest('hex');
            };
            expect(full.projectionDigest).toBe(digest(fullResponse));
            const unchanged = await handler({ machineId: 'test-machine', locale: 'fr-FR',
                knownProjectionDigest: full.projectionDigest });
            expect(Buffer.byteLength(JSON.stringify(unchanged))).toBeLessThanOrEqual(256);
            expect(DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema.parse(unchanged))
                .toEqual({ protocolVersion: 1, unchanged: true, projectionDigest: full.projectionDigest });
            const fullAgain = await handler({ machineId: 'test-machine', locale: 'fr-FR' });
            expect.soft(fullAgain).toBe(fullResponse);
            const equivalentHostResponse = await handler({ machineId: 'test-machine', locale: 'fr-FR',
                reactNativeHostRuntimeIdentity: { platform: 'ios', channel: 'internal', appVersion: '99.0.0' },
            });
            expect(equivalentHostResponse).toEqual(fullAgain);
            expect.soft(equivalentHostResponse).toBe(fullAgain);
            const equivalentFullBuildReads = installedPackageReads;
            const equivalentFullResponses = new Set([fullResponse, fullAgain, equivalentHostResponse]).size;
            expect.soft(equivalentFullBuildReads).toBe(1);
            // Full discovery and admission-only reads share the same cold declarations.
            const admissionResponse = await handler({
                machineId: 'test-machine', locale: 'fr-FR', selection: 'connectedAccountAdmission',
            });
            const admission = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(admissionResponse);
            expect.soft(await handler({ machineId: 'test-machine', locale: 'ja', selection: 'connectedAccountAdmission',
                reactNativeHostRuntimeIdentity: { platform: 'android', channel: 'store', appVersion: '99.0.0' },
            })).toBe(admissionResponse);
            const selectedResponse = await handler({ machineId: 'test-machine', selection: 'agents' });
            const selected = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(selectedResponse);
            expect.soft(await handler({ machineId: 'test-machine', selection: 'agents', locale: 'ja' })).toBe(selectedResponse);
            const beforeWorkflow = { serverFeatureReads, installedPackageReads };
            const workflowResponse = await handler({ machineId: 'test-machine', selection: 'workflowMaterialization' });
            const workflow = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(workflowResponse);
            expect(await handler({ machineId: 'test-machine', selection: 'workflowMaterialization', locale: 'ja' })).toBe(workflowResponse);
            expect({ serverFeatureReads, installedPackageReads }).toEqual(beforeWorkflow);
            expect(workflow.projection.agentsById).toEqual(full.projection.agentsById);
            expect(workflow.projection.actionsById).toEqual(full.projection.actionsById);
            expect(workflow.projection).toMatchObject({ installedPackagesById: {}, settingsById: {},
                familiesById: {}, resourcesById: {}, diagnostics: [] });
            expect(workflow.automationEligibleEvents).toBeUndefined();
            expect(workflow.composerSurfaceCatalog).toBeUndefined();
            expect(serverFeatureReads).toBeGreaterThan(0);
            expect(installedPackageReads).toBeGreaterThan(0);
            expect(executionOriginContextReads).toBeGreaterThan(0);
            expect(settings.projection.settingsById).toEqual(full.projection.settingsById);
            expect(admission.projection.installedPackagesById).toEqual(full.projection.installedPackagesById);
            expect(admission.projection.actionsById).toEqual(full.projection.actionsById);
            // Purpose setup/readiness consumes declared services and availability.
            let comparedPurposes = 0;
            for (const action of Object.values(initialAdmission.projection.actionsById)) {
                for (const declaration of action.connectedAccountPurposes ?? []) {
                    comparedPurposes += 1;
                    const purpose = { consumer: { pluginId: action.pluginId, localId: action.id }, purpose: declaration.purpose };
                    const read = (projection: typeof admission.projection) => readDeclaredConnectedAccountPurposeV1({
                        purpose, projection, machineProvisionersById: projection.familiesById.machineProvisioners?.entriesById ?? {},
                    });
                    expect(read(initialAdmission.projection)).toEqual(read(admission.projection));
                }
            }
            expect(comparedPurposes).toBeGreaterThan(0);
            expect(admission.projection.resourcesById).toEqual(full.projection.resourcesById);
            expect(admission.projection.familiesById).toEqual({
                connectedAccounts: full.projection.familiesById.connectedAccounts,
                machineProvisioners: full.projection.familiesById.machineProvisioners,
                accessProviders: full.projection.familiesById.accessProviders,
                scmHostingProviders: full.projection.familiesById.scmHostingProviders,
            });
            // A fresh build must agree with the retained descriptive response.
            invalidateDaemonContributionRegistryProjectionCache();
            expect(await handler({ machineId: 'test-machine', locale: 'fr-FR',
                reactNativeHostRuntimeIdentity: { platform: 'ios', channel: 'internal', appVersion: '99.0.0' },
            })).toEqual(fullAgain);
            console.info(JSON.stringify({ method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                bytes: byteSize(full), agentSelectionBytes: byteSize(selected), equivalentFullBuildReads, equivalentFullResponses, families,
                automationEligibleEventsBytes: byteSize(full.automationEligibleEvents ?? null),
                composerSurfaceCatalogBytes: byteSize(full.composerSurfaceCatalog ?? null) }));
            expect(Object.keys(full.projection.actionsById).length).toBeGreaterThan(0);
            expect(selected.projection.agentsById).toEqual(full.projection.agentsById);
            const artifactBytes: string[] = [];
            JSON.stringify(full, (key, value) => {
                // A schema may declare this property; only a string value carries bytes.
                if (key === 'bytesBase64' && typeof value === 'string') artifactBytes.push(value);
                return value;
            });
            expect(artifactBytes).toEqual([]);
            // Automation setup Actions still carry the schemas their forms
            // consume. Only the general Action catalog uses targeted reads.
            expect(Object.values(full.projection.actionsById).some(action => (
                'inputSchema' in action || 'outputSchema' in action
            ))).toBe(false);
            expect(byteSize(selected)).toBeLessThan(byteSize(full));
            expect(byteSize(settings)).toBeLessThan(byteSize(full));
            expect(byteSize(admission)).toBeLessThan(byteSize(full));
            expect(await handler({ machineId: 'test-machine', locale: 'fr-FR' })).toEqual(full);
            const japaneseResponse = await handler({
                machineId: 'test-machine', locale: 'ja',
            });
            const japanese = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(japaneseResponse);
            expect(japanese.projectionDigest).toBe(digest(japaneseResponse));
            expect(await handler({ machineId: 'test-machine', locale: 'ja', knownProjectionDigest: japanese.projectionDigest }))
                .toEqual({ protocolVersion: 1, unchanged: true, projectionDigest: japanese.projectionDigest });
            // Authority must still resolve before comparing a digest, even if
            // the registry generation has not changed.
            serverIdentityId = 'srv_cost_changed';
            const changedResponse = await handler({
                machineId: 'test-machine', locale: 'fr-FR', knownProjectionDigest: full.projectionDigest,
            });
            const changed = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(changedResponse);
            expect(changed.projection.generation).toBe(full.projection.generation);
            expect(changed.projectionDigest).not.toBe(full.projectionDigest);
            expect(changed.projectionDigest).toBe(digest(changedResponse));
            serverIdentityId = 'srv_cost';
            console.info(JSON.stringify({ conditionalDescribeFullBytes: byteSize(full),
                conditionalDescribeUnchangedBytes: byteSize(unchanged) }));
            const coldWindows = [];
            for (let repeat = 0; repeat < 5; repeat += 1) {
                invalidateDaemonContributionRegistryProjectionCache();
                const before = installedPackageReads;
                const catalog = blockNextCatalogRead();
                const started = performance.now();
                const concurrent = Array.from({ length: 4 }, () => handler({ machineId: 'test-machine', locale: 'fr-FR' }));
                try {
                    await catalog.entered;
                    await new Promise(resolve => setImmediate(resolve));
                } finally {
                    catalog.release();
                }
                const responses = await Promise.all(concurrent);
                const coldMs = performance.now() - started;
                const coldBuilds = installedPackageReads - before;
                const warmStarted = performance.now();
                const warm = await handler({ machineId: 'test-machine', locale: 'fr-FR' });
                coldWindows.push({ callers: concurrent.length, coldBuilds, warmBuilds: installedPackageReads - before - coldBuilds,
                    responseIdentities: new Set(responses).size, coldMs, warmMs: performance.now() - warmStarted });
                expect(coldBuilds).toBe(1);
                expect(installedPackageReads - before).toBe(1);
                for (const response of responses) expect(response).toBe(warm);
            }
            console.info(JSON.stringify({ measurement: 'describe-cold-amplification', basis: 'source harness, real bundled registry',
                cores: cpus().length, load: loadavg(), coldWindows }));
            // The catalog is a filesystem boundary. A slower earlier request
            // must use the authority observed after preparation, not republish
            // the origin retired while it waited. Exercise both selected and
            // full demand, including withdrawal rather than last-known-good.
            expect(Object.values(full.projection.actionsById).some(action => action.executionOrigin)).toBe(true);
            for (const selection of ['connectedAccountAdmission', undefined] as const) {
                for (const currentServerIdentityId of ['srv_origin_current', null]) {
                    invalidateDaemonContributionRegistryProjectionCache();
                    serverIdentityId = 'srv_origin_before';
                    const catalog = blockNextCatalogRead();
                    const request = { machineId: 'test-machine', ...(selection ? { selection } : {}) };
                    const earlier = handler(request);
                    await catalog.entered;
                    serverIdentityId = currentServerIdentityId;
                    let current;
                    try { current = await handler(request); } finally { catalog.release(); }
                    const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(current).projection;
                    const origins = Object.values(projection.actionsById).flatMap(action => action.executionOrigin ? [action.executionOrigin] : []);
                    if (currentServerIdentityId === null) expect(origins).toEqual([]);
                    else {
                        expect(origins.length).toBeGreaterThan(0);
                        expect(origins.every(origin => origin.serverIdentityId === currentServerIdentityId)).toBe(true);
                    }
                    expect.soft(await earlier).toBe(current);
                    expect.soft(await handler(request)).toBe(current);
                }
            }
            // Withdrawal and recovery can cross two initial input witnesses.
            // Once both filesystem reads finish, neither build may wait on the
            // other's now-superseded initial witness. No timeout is involved:
            // each event-loop turn drains all runnable preparation microtasks.
            invalidateDaemonContributionRegistryProjectionCache();
            serverIdentityId = 'srv_origin_before';
            const firstCatalog = blockNextCatalogRead();
            let secondCatalog: ReturnType<typeof blockNextCatalogRead> | undefined;
            const request = { machineId: 'test-machine', selection: 'connectedAccountAdmission' };
            const first = handler(request);
            let firstSettled = false;
            void first.then(() => { firstSettled = true; }, () => { firstSettled = true; });
            try {
                await firstCatalog.entered;
                serverIdentityId = null;
                secondCatalog = blockNextCatalogRead();
                const second = handler(request);
                let secondSettled = false;
                void second.then(() => { secondSettled = true; }, () => { secondSettled = true; });
                await secondCatalog.entered;
                firstCatalog.release();
                await new Promise(resolve => setImmediate(resolve));
                serverIdentityId = 'srv_origin_before';
                secondCatalog.release();
                await new Promise(resolve => setImmediate(resolve));
                expect(firstSettled).toBe(true);
                expect(secondSettled).toBe(true);
                await Promise.all([first, second]);
            } finally {
                firstCatalog.release();
                secondCatalog?.release();
            }
        } finally {
            clock.mockRestore();
            await runtime.dispose();
            if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
            else process.env.HAPPIER_HOME_DIR = previousHome;
            reloadConfiguration();
            invalidateDaemonContributionRegistryProjectionCache();
        }
    }, 120_000);

    it('returns verified Artifact metadata and detects changed installed files on the next read', async () => {
        const relativePath = 'hosted-web/panel/index.html';
        const bytes = new Uint8Array(2 * 1024 * 1024).fill(97);
        const files = [{ relativePath, bytes }];
        const digest = computePluginUiArtifactFileSetSha256DigestV1(files);
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'panel', tier: 'hostedWeb', entry: relativePath,
            files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
            digest, builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0',
        });
        const author = definePlugin({ id: 'cost.plugin', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            ui: { renderers: [{ id: 'panel-renderer', kind: 'hostedWeb',
                source: { kind: 'artifact', artifact: 'panel' } }] },
        });
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: author.manifest,
            files: { 'daemon.mjs': 'export function activate() {}',
                [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/ui-artifacts.json`]: JSON.stringify({ version: 2, entries: [graph] }),
                [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${relativePath}`]: Buffer.from(bytes).toString('utf8'),
            } }], coldStart: true });
        const runtime = fixture.registry;
        const generation = fixture.committed.generations.get('cost.plugin');
        if (!generation) throw new Error('Missing admitted Artifact fixture');
        const installedRoot = join(generation.rootPath, GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH);
        try {
            const handlers = new Map<string, RpcHandler>();
            let hostedWebEnabled = true;
            let failCatalogRead = false;
            let catalogReads = 0;
            let catalogGate: Promise<void> | undefined;
            registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } },
                { resolveRuntimeRegistry: async () => runtime, resolveGeneration: async () => 1,
                    processEnv: { HAPPIER_FEATURE_PLUGINS_UI_HOSTED_WEB__ENABLED: '1' },
                    // Home features and the installed-package filesystem are system boundaries.
                    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                        features: { plugins: { enabled: true, ui: { enabled: hostedWebEnabled, hostedWeb: { enabled: true } } } },
                    }) }),
                    resolveInstalledPackages: async () => {
                        catalogReads += 1;
                        if (failCatalogRead) { failCatalogRead = false; throw new Error('catalog filesystem unavailable'); }
                        await catalogGate;
                        return [];
                    },
                });
            const describe = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)!;
            const noFrame = await describe({ machineId: 'test-machine' });
            expect(DaemonContributionRegistryProjectionDescribeResponseSchema.parse(noFrame).projection.familiesById.pluginUi
                ?.entriesById['hostedWeb:cost.plugin:panel-renderer']).toMatchObject({ runtime: {
                    state: 'fallback', decision: { reason: 'hosted_web_frame_adapter_unavailable' },
                } });
            const webRequest = { machineId: 'test-machine', hostedWebFrameCapability: { platform: 'web', adapter: 'domIframe' } };
            const web = await describe(webRequest);
            expect(web).not.toBe(noFrame);
            expect(DaemonContributionRegistryProjectionDescribeResponseSchema.parse(web).projection.familiesById.pluginUi
                ?.entriesById['hostedWeb:cost.plugin:panel-renderer']).toMatchObject({ runtime: { state: 'available' } });
            expect(await describe({ machineId: 'test-machine', hostedWebFrameCapability: { platform: 'ios', adapter: 'WKWebView' } })).toBe(web);
            invalidateDaemonContributionRegistryProjectionCache();
            expect(await describe({ machineId: 'test-machine', hostedWebFrameCapability: { platform: 'ios', adapter: 'WKWebView' } })).toEqual(web);
            await expect(describe({ machineId: 'test-machine', hostedWebFrameCapability: { platform: 'web', adapter: 'WKWebView' } })).rejects.toThrow();
            hostedWebEnabled = false;
            const disabled = await describe(webRequest);
            expect(disabled).not.toBe(web);
            expect(DaemonContributionRegistryProjectionDescribeResponseSchema.parse(disabled).projection.familiesById.pluginUi
                ?.entriesById['hostedWeb:cost.plugin:panel-renderer']).toMatchObject({ runtime: {
                    state: 'fallback', decision: { reason: 'feature_disabled' },
                } });
            invalidateDaemonContributionRegistryProjectionCache();
            failCatalogRead = true;
            await expect(describe(webRequest)).rejects.toThrow('catalog filesystem unavailable');
            const readsBeforeConcurrent = catalogReads;
            let releaseCatalog = () => {};
            catalogGate = new Promise<void>(resolve => { releaseCatalog = resolve; });
            const pending = [describe(webRequest), describe(webRequest), describe(webRequest)];
            await new Promise(resolve => setImmediate(resolve));
            releaseCatalog();
            const responses = await Promise.all(pending);
            expect(catalogReads - readsBeforeConcurrent).toBe(1);
            expect(responses[1]).toBe(responses[0]);
            expect(responses[2]).toBe(responses[0]);
            const request = { machineId: 'test-machine', artifactFamily: 'hostedWeb', cacheIdentity: { artifactDigest: digest } };
            const read = () => readDaemonPluginUiArtifactBytes(request, { resolveRuntimeRegistry: async () => runtime });
            // Same filesystem-produced Buffer as the real RPC. Hashing a plain
            // Uint8Array instead would compare different native/JS workloads.
            // This comparator omits registry admission, so it is a lower
            // bound on the incumbent's cost, not an artificial extra workload.
            const incumbent = async () => {
                const resolved = await resolveContainedPluginResourcePath({ pluginRootPath: installedRoot, resourcePath: relativePath });
                if (!resolved) throw new Error('Artifact fixture path is not contained');
                const loadedBytes = await readFile(resolved.absolutePath);
                expect(computePluginUiArtifactSha256DigestV1(loadedBytes)).toBe(graph.files[0].digest);
                expect(verifyPluginUiArtifactFileSetIntegrityV1({ files: [{ relativePath, bytes: loadedBytes }], integrity: {
                    digest, pluginId: 'cost.plugin', contributionId: 'panel-renderer', artifactKind: 'hostedWebAsset',
                } }).ok).toBe(true);
                return DaemonPluginUiArtifactBytesReadResponseSchema.parse({ ok: true, artifactFamily: 'hostedWeb',
                    cacheIdentity: request.cacheIdentity, artifact: { artifactKind: 'hostedWebAsset', digest, byteSize: bytes.byteLength },
                    files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(loadedBytes), byteSize: loadedBytes.byteLength,
                        bytesBase64: Buffer.from(loadedBytes).toString('base64') }],
                });
            };
            const expected = await incumbent();
            expect(await read()).toEqual(expected);
            // A new request must still catch mutable installed files; no cache
            // or second identity authority is introduced by metadata reuse.
            await writeFile(join(installedRoot, relativePath), new Uint8Array(bytes.length).fill(98));
            expect(await read()).toMatchObject({ ok: false, code: 'artifact_integrity_failed' });
        } finally { invalidateDaemonContributionRegistryProjectionCache(); await fixture.dispose(); }
    });
});

const abortableArtifactDelay = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason);
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal!.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });

describe('generated plugin UI artifact graph parallel read cost contract', () => {
    it('overlaps multi-file hostedWeb and reactNative artifact reads with matched 1:1 counts and declaration-order output under reverse completion', async () => {
        // Hosted Web multi-file artifact graph (4 files in explicit declaration order).
        const hostedSpecs = [
            { relativePath: 'hosted-web/bundle/index.html', content: '<!doctype html><script src="./chunk-a.js"></script>', delayMs: 110 },
            { relativePath: 'hosted-web/bundle/chunk-a.js', content: 'export const alpha = "a-payload";', delayMs: 80 },
            { relativePath: 'hosted-web/bundle/chunk-b.js', content: 'export const beta = "b-payload";', delayMs: 50 },
            { relativePath: 'hosted-web/bundle/styles.css', content: 'body { color: #111; }', delayMs: 20 },
        ] as const;
        const hostedBytesByPath = new Map(hostedSpecs.map((spec) => [spec.relativePath, Buffer.from(spec.content, 'utf8')]));
        const hostedDelayByName = new Map(hostedSpecs.map((spec) => [basename(spec.relativePath), spec.delayMs]));
        const hostedFileSetDigest = computePluginUiArtifactFileSetSha256DigestV1(
            hostedSpecs.map((spec) => ({ relativePath: spec.relativePath, bytes: hostedBytesByPath.get(spec.relativePath)! })),
        );
        const hostedGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'bundle',
            tier: 'hostedWeb',
            entry: hostedSpecs[0].relativePath,
            files: hostedSpecs.map((spec) => {
                const bytes = hostedBytesByPath.get(spec.relativePath)!;
                return {
                    relativePath: spec.relativePath,
                    digest: computePluginUiArtifactSha256DigestV1(bytes),
                    byteSize: bytes.byteLength,
                };
            }),
            digest: hostedFileSetDigest,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: '^1.0.0',
        });
        const hostedAuthor = definePlugin({
            id: 'cost.parallel-hosted',
            version: '1.0.0',
            entrypoints: { daemon: './daemon.mjs' },
            ui: {
                renderers: [{
                    id: 'parallel-panel',
                    kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: 'bundle' },
                }],
            },
        });
        const hostedFiles: Record<string, string | Buffer> = {
            'daemon.mjs': 'export function activate() {}',
            [GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH]: JSON.stringify({ version: 2, entries: [hostedGraph] }),
        };
        for (const spec of hostedSpecs) {
            hostedFiles[`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${spec.relativePath}`] = hostedBytesByPath.get(spec.relativePath)!;
        }
        const hostedFixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: hostedAuthor.manifest, files: hostedFiles }],
            coldStart: true,
        });
        try {
            let inFlight = 0;
            let peakReads = 0;
            const readsByName = new Map<string, number>();
            const completionOrder: string[] = [];
            const response = await readDaemonPluginUiArtifactBytes(
                {
                    machineId: 'machine-parallel-hosted',
                    artifactFamily: 'hostedWeb',
                    cacheIdentity: { artifactDigest: hostedFileSetDigest },
                },
                {
                    resolveRuntimeRegistry: async () => hostedFixture.registry,
                    readArtifactFile: async (absolutePath) => {
                        const name = basename(absolutePath);
                        readsByName.set(name, (readsByName.get(name) ?? 0) + 1);
                        inFlight += 1;
                        peakReads = Math.max(peakReads, inFlight);
                        try {
                            await abortableArtifactDelay(hostedDelayByName.get(name) ?? 10);
                            const bytes = await readFile(absolutePath);
                            completionOrder.push(name);
                            return bytes;
                        } finally {
                            inFlight -= 1;
                        }
                    },
                },
            );
            expect(response.ok).toBe(true);
            if (!response.ok) return;
            expect(peakReads).toBe(4);
            expect(inFlight).toBe(0);
            expect(completionOrder).toEqual(['styles.css', 'chunk-b.js', 'chunk-a.js', 'index.html']);
            expect(response.files.map((file) => file.relativePath)).toEqual(
                hostedSpecs.map((spec) => spec.relativePath),
            );
            for (const spec of hostedSpecs) {
                const name = basename(spec.relativePath);
                expect(readsByName.get(name)).toBe(1);
                const loaded = response.files.find((file) => file.relativePath === spec.relativePath);
                expect(Buffer.from(loaded!.bytesBase64, 'base64').toString('utf8')).toBe(spec.content);
                expect(loaded!.digest).toBe(computePluginUiArtifactSha256DigestV1(hostedBytesByPath.get(spec.relativePath)!));
            }
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            await hostedFixture.dispose();
        }

        // React Native executable artifact graph (single-file V2 tuple contract).
        const rnEntryPath = 'react-native/view/entry.cjs.bundle';
        const rnContent = 'exports.activate = () => ({ ok: true });';
        const rnBytes = Buffer.from(rnContent, 'utf8');
        const rnFileSetDigest = computePluginUiArtifactFileSetSha256DigestV1([
            { relativePath: rnEntryPath, bytes: rnBytes },
        ]);
        const rnGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'view',
            tier: 'reactNative',
            entry: rnEntryPath,
            files: [{
                relativePath: rnEntryPath,
                digest: computePluginUiArtifactSha256DigestV1(rnBytes),
                byteSize: rnBytes.byteLength,
            }],
            digest: rnFileSetDigest,
            builtWith: { bundler: 'esbuild', version: '0.25.0' },
            executable: { exports: ['activate'] },
            hostUiApiRange: '^1.0.0',
        });
        const rnFiles: Record<string, string | Buffer> = {
            'daemon.mjs': 'export function activate() {}',
            [GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH]: JSON.stringify({ version: 2, entries: [rnGraph] }),
            [`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${rnEntryPath}`]: rnBytes,
        };
        const rnFixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [{
                manifest: createPluginManifestV2Fixture({
                    id: 'cost.parallel-rn',
                    contributes: {
                        actions: [{
                            id: 'open-view',
                            title: 'Open view',
                            dangerLevel: 'safe',
                            scopes: ['global'],
                            surfaces: ['ui'],
                            placementBindings: [],
                            execution: {
                                target: 'client',
                                platforms: ['web'],
                                client: { artifactId: 'view', exportName: 'activate' },
                            },
                        }],
                    },
                }),
                files: rnFiles,
            }],
        });
        try {
            let inFlight = 0;
            let peakReads = 0;
            const readsByName = new Map<string, number>();
            const response = await readDaemonPluginUiArtifactBytes(
                {
                    machineId: 'machine-parallel-rn',
                    artifactFamily: 'reactNative',
                    cacheIdentity: { artifactDigest: rnFileSetDigest },
                },
                {
                    resolveRuntimeRegistry: async () => rnFixture.registry,
                    readArtifactFile: async (absolutePath) => {
                        const name = basename(absolutePath);
                        readsByName.set(name, (readsByName.get(name) ?? 0) + 1);
                        inFlight += 1;
                        peakReads = Math.max(peakReads, inFlight);
                        try {
                            await abortableArtifactDelay(20);
                            return await readFile(absolutePath);
                        } finally {
                            inFlight -= 1;
                        }
                    },
                },
            );
            expect(response.ok).toBe(true);
            if (!response.ok) return;
            expect(peakReads).toBe(1);
            expect(inFlight).toBe(0);
            expect(response.files.map((file) => file.relativePath)).toEqual([rnEntryPath]);
            expect(readsByName.get('entry.cjs.bundle')).toBe(1);
            expect(Buffer.from(response.files[0]!.bytesBase64, 'base64').toString('utf8')).toBe(rnContent);
            expect(response.files[0]!.digest).toBe(computePluginUiArtifactSha256DigestV1(rnBytes));
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            await rnFixture.dispose();
        }
    });

    it('preserves bidirectional declaration-order error precedence across corrupt, read-error, missing, and symlink path-escape files', async () => {
        const specs = [
            { relativePath: 'hosted-web/err-panel/index.html', content: '<html>entry-valid</html>' },
            { relativePath: 'hosted-web/err-panel/chunk-a.js', content: 'export const a = "valid-a";' },
            { relativePath: 'hosted-web/err-panel/chunk-b.js', content: 'export const b = "valid-b";' },
        ] as const;
        const originalBytes = new Map(specs.map((spec) => [spec.relativePath, Buffer.from(spec.content, 'utf8')]));
        const fileSetDigest = computePluginUiArtifactFileSetSha256DigestV1(
            specs.map((spec) => ({ relativePath: spec.relativePath, bytes: originalBytes.get(spec.relativePath)! })),
        );
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'err-panel',
            tier: 'hostedWeb',
            entry: specs[0].relativePath,
            files: specs.map((spec) => {
                const bytes = originalBytes.get(spec.relativePath)!;
                return {
                    relativePath: spec.relativePath,
                    digest: computePluginUiArtifactSha256DigestV1(bytes),
                    byteSize: bytes.byteLength,
                };
            }),
            digest: fileSetDigest,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: '^1.0.0',
        });
        const author = definePlugin({
            id: 'cost.parallel-errors',
            version: '1.0.0',
            entrypoints: { daemon: './daemon.mjs' },
            ui: {
                renderers: [{
                    id: 'err-renderer',
                    kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: 'err-panel' },
                }],
            },
        });
        const files: Record<string, string | Buffer> = {
            'daemon.mjs': 'export function activate() {}',
            [GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH]: JSON.stringify({ version: 2, entries: [graph] }),
        };
        for (const spec of specs) {
            files[`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${spec.relativePath}`] = originalBytes.get(spec.relativePath)!;
        }
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: author.manifest, files }],
            coldStart: true,
        });
        const generation = fixture.committed.generations.get('cost.parallel-errors');
        if (!generation) throw new Error('Missing admitted error-precedence fixture');
        const installedRoot = join(generation.rootPath, GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH);
        const outsideDir = await mkdtemp(join(tmpdir(), 'happier-artifact-escape-'));
        const outsideFile = join(outsideDir, 'secret-outside.txt');
        await writeFile(outsideFile, 'outside-root-secret', 'utf8');

        const restoreAllFiles = async () => {
            for (const spec of specs) {
                const target = join(installedRoot, spec.relativePath);
                await unlink(target).catch(() => undefined);
                await writeFile(target, originalBytes.get(spec.relativePath)!);
            }
        };

        const request = {
            machineId: 'machine-parallel-errors',
            artifactFamily: 'hostedWeb',
            cacheIdentity: { artifactDigest: fileSetDigest },
        };

        try {
            // Direction A: slow corrupt index 0 vs fast read-error index 1 vs immediate symlink escape index 2 -> index 0 wins.
            await writeFile(join(installedRoot, specs[0].relativePath), Buffer.from('<html>corrupted-0!</html>', 'utf8'));
            await unlink(join(installedRoot, specs[2].relativePath));
            await symlink(outsideFile, join(installedRoot, specs[2].relativePath));
            {
                let inFlight = 0;
                let peakReads = 0;
                const readsByName = new Map<string, number>();
                const result = await readDaemonPluginUiArtifactBytes(request, {
                    resolveRuntimeRegistry: async () => fixture.registry,
                    readArtifactFile: async (absolutePath) => {
                        const name = basename(absolutePath);
                        readsByName.set(name, (readsByName.get(name) ?? 0) + 1);
                        inFlight += 1;
                        peakReads = Math.max(peakReads, inFlight);
                        try {
                            if (name === 'index.html') {
                                await abortableArtifactDelay(80);
                                return await readFile(absolutePath);
                            }
                            if (name === 'chunk-a.js') {
                                await abortableArtifactDelay(15);
                                throw new Error('EIO_chunk_a');
                            }
                            return await readFile(absolutePath);
                        } finally {
                            inFlight -= 1;
                        }
                    },
                });
                expect(peakReads).toBe(2);
                expect(inFlight).toBe(0);
                expect(readsByName.get('chunk-b.js') ?? 0).toBe(0);
                expect(result).toEqual({
                    ok: false,
                    code: 'artifact_integrity_failed',
                    diagnostics: ['hosted_web_artifact_file_integrity_failed'],
                });
            }

            // Direction B (reversed failure types): slow read-error index 0 vs fast corrupt index 1 vs missing index 2 -> index 0 wins.
            await restoreAllFiles();
            await writeFile(join(installedRoot, specs[1].relativePath), Buffer.from('export const a = "corrupt";', 'utf8'));
            await unlink(join(installedRoot, specs[2].relativePath));
            {
                let inFlight = 0;
                let peakReads = 0;
                const result = await readDaemonPluginUiArtifactBytes(request, {
                    resolveRuntimeRegistry: async () => fixture.registry,
                    readArtifactFile: async (absolutePath) => {
                        const name = basename(absolutePath);
                        inFlight += 1;
                        peakReads = Math.max(peakReads, inFlight);
                        try {
                            if (name === 'index.html') {
                                await abortableArtifactDelay(80);
                                throw new Error('EIO_index');
                            }
                            await abortableArtifactDelay(15);
                            return await readFile(absolutePath);
                        } finally {
                            inFlight -= 1;
                        }
                    },
                });
                expect(peakReads).toBe(2);
                expect(inFlight).toBe(0);
                expect(result).toEqual({
                    ok: false,
                    code: 'artifact_read_failed',
                    diagnostics: ['hosted_web_artifact_read_failed'],
                });
            }

            // Direction C: real symlink path-escape at index 0 vs fast corrupt index 1 vs fast read-error index 2 -> index 0 wins, 0 reads of escaped file.
            await restoreAllFiles();
            await unlink(join(installedRoot, specs[0].relativePath));
            await symlink(outsideFile, join(installedRoot, specs[0].relativePath));
            await writeFile(join(installedRoot, specs[1].relativePath), Buffer.from('export const a = "corrupt";', 'utf8'));
            {
                let inFlight = 0;
                let peakReads = 0;
                const readsByName = new Map<string, number>();
                const result = await readDaemonPluginUiArtifactBytes(request, {
                    resolveRuntimeRegistry: async () => fixture.registry,
                    readArtifactFile: async (absolutePath) => {
                        const name = basename(absolutePath);
                        readsByName.set(name, (readsByName.get(name) ?? 0) + 1);
                        inFlight += 1;
                        peakReads = Math.max(peakReads, inFlight);
                        try {
                            await abortableArtifactDelay(20);
                            if (name === 'chunk-b.js') throw new Error('EIO_chunk_b');
                            return await readFile(absolutePath);
                        } finally {
                            inFlight -= 1;
                        }
                    },
                });
                expect(peakReads).toBe(2);
                expect(inFlight).toBe(0);
                expect(readsByName.get('index.html') ?? 0).toBe(0);
                expect(readsByName.get('secret-outside.txt') ?? 0).toBe(0);
                expect(result).toEqual({
                    ok: false,
                    code: 'artifact_unavailable',
                    diagnostics: ['hosted_web_artifact_path_invalid'],
                });
            }

            // Direction D: missing/unlinked index 0 vs corrupt index 1 -> index 0 wins.
            await restoreAllFiles();
            await unlink(join(installedRoot, specs[0].relativePath));
            await writeFile(join(installedRoot, specs[1].relativePath), Buffer.from('export const a = "corrupt";', 'utf8'));
            {
                const result = await readDaemonPluginUiArtifactBytes(request, {
                    resolveRuntimeRegistry: async () => fixture.registry,
                });
                expect(result).toEqual({
                    ok: false,
                    code: 'artifact_unavailable',
                    diagnostics: ['hosted_web_artifact_path_invalid'],
                });
            }
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            await fixture.dispose();
            await rm(outsideDir, { recursive: true, force: true });
        }
    });

    it('honors pre-aborted and mid-flight AbortSignal cancellation without misclassifying aborts as artifact_read_failed', async () => {
        const specs = [
            { relativePath: 'hosted-web/abort-panel/index.html', content: '<html>abort-entry</html>' },
            { relativePath: 'hosted-web/abort-panel/a.js', content: 'export const a = 1;' },
            { relativePath: 'hosted-web/abort-panel/b.js', content: 'export const b = 2;' },
        ] as const;
        const bytesByPath = new Map(specs.map((spec) => [spec.relativePath, Buffer.from(spec.content, 'utf8')]));
        const fileSetDigest = computePluginUiArtifactFileSetSha256DigestV1(
            specs.map((spec) => ({ relativePath: spec.relativePath, bytes: bytesByPath.get(spec.relativePath)! })),
        );
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'abort-panel',
            tier: 'hostedWeb',
            entry: specs[0].relativePath,
            files: specs.map((spec) => {
                const bytes = bytesByPath.get(spec.relativePath)!;
                return {
                    relativePath: spec.relativePath,
                    digest: computePluginUiArtifactSha256DigestV1(bytes),
                    byteSize: bytes.byteLength,
                };
            }),
            digest: fileSetDigest,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: '^1.0.0',
        });
        const author = definePlugin({
            id: 'cost.parallel-abort',
            version: '1.0.0',
            entrypoints: { daemon: './daemon.mjs' },
            ui: {
                renderers: [{
                    id: 'abort-renderer',
                    kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: 'abort-panel' },
                }],
            },
        });
        const files: Record<string, string | Buffer> = {
            'daemon.mjs': 'export function activate() {}',
            [GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH]: JSON.stringify({ version: 2, entries: [graph] }),
        };
        for (const spec of specs) {
            files[`${GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH}/${spec.relativePath}`] = bytesByPath.get(spec.relativePath)!;
        }
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: author.manifest, files }],
            coldStart: true,
        });
        const request = {
            machineId: 'machine-parallel-abort',
            artifactFamily: 'hostedWeb',
            cacheIdentity: { artifactDigest: fileSetDigest },
        };
        try {
            // Pre-aborted signal makes zero filesystem reads.
            let preReadCount = 0;
            const pre = new AbortController();
            const preReason = new Error('artifact_graph_pre_aborted');
            pre.abort(preReason);
            await expect(
                readDaemonPluginUiArtifactBytes(
                    request,
                    {
                        resolveRuntimeRegistry: async () => fixture.registry,
                        readArtifactFile: async (absolutePath) => {
                            preReadCount += 1;
                            return await readFile(absolutePath);
                        },
                    },
                    pre.signal,
                ),
            ).rejects.toBe(preReason);
            expect(preReadCount).toBe(0);

            // Mid-flight abort cancels overlapping reads and propagates signal.reason.
            const mid = new AbortController();
            const midReason = new Error('artifact_graph_mid_aborted');
            let inFlight = 0;
            let peakReads = 0;
            let abortTimer: ReturnType<typeof setTimeout> | null = null;
            try {
                await expect(
                    readDaemonPluginUiArtifactBytes(
                        request,
                        {
                            resolveRuntimeRegistry: async () => fixture.registry,
                            readArtifactFile: async (absolutePath) => {
                                inFlight += 1;
                                peakReads = Math.max(peakReads, inFlight);
                                if (inFlight === specs.length && !mid.signal.aborted) {
                                    if (abortTimer) clearTimeout(abortTimer);
                                    abortTimer = setTimeout(() => mid.abort(midReason), 0);
                                } else if (!abortTimer) {
                                    abortTimer = setTimeout(() => mid.abort(midReason), 120);
                                }
                                try {
                                    await abortableArtifactDelay(300, mid.signal);
                                    return await readFile(absolutePath);
                                } finally {
                                    inFlight -= 1;
                                }
                            },
                        },
                        mid.signal,
                    ),
                ).rejects.toBe(midReason);
                expect(peakReads).toBe(3);
                expect(inFlight).toBe(0);
            } finally {
                if (abortTimer) clearTimeout(abortTimer);
            }
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            await fixture.dispose();
        }
    });
    it("narrows workflowMaterialization actionsById to actionPluginIds while matching full entry parity", async () => {
        const { buildPluginWorkflowMaterializationProjectionV2 } = await import("@/plugins/projection/registry/projection/v2");
        const base = getResolvedContributionRegistry();
        const occurrenceIdsByPluginId = Object.fromEntries(
            (base.pluginDeclarations ?? []).map((plugin, index) => [plugin.pluginId, `occ-wf-scope-${index}`]),
        );
        const registry = { ...base, occurrenceIdsByPluginId: occurrenceIdsByPluginId as NonNullable<typeof base.occurrenceIdsByPluginId> };
        const fullWorkflow = buildPluginWorkflowMaterializationProjectionV2({ registry, generation: 1 });
        const scopedDesign = buildPluginWorkflowMaterializationProjectionV2({
            registry,
            generation: 1,
            actionPluginIds: ["happier.design"],
        });
        const expectedDesignActions = Object.fromEntries(
            Object.entries(fullWorkflow.actionsById).filter(([, action]) => action.pluginId === "happier.design"),
        );
        expect(Object.keys(expectedDesignActions).length).toBeGreaterThan(0);
        expect(Object.keys(scopedDesign.actionsById).length).toBeLessThan(Object.keys(fullWorkflow.actionsById).length);
        expect(scopedDesign.actionsById).toEqual(expectedDesignActions);
        expect(scopedDesign.agentsById).toEqual(fullWorkflow.agentsById);
    });
});
