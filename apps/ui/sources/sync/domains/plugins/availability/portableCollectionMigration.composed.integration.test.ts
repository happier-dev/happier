import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, it, vi } from 'vitest';
import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityUiArtifactReadActionInputV1Schema,
    PluginAvailabilityUiArtifactReadActionOutputV1Schema,
    projectPluginMachineMaterializationReportFactsV1,
} from '@happier-dev/protocol/plugins/availability';
import {
    normalizePluginAccountCollectionContractV1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1,
    PluginCollectionCandidatePreparationStageRequestV1Schema,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createPluginUiArtifactArchiveV1, encodePluginUiArtifactArchiveBodyV1, PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import {
    configureConnectedServerSocketBoundary,
    installDisconnectedServerSocketBoundary,
    setSocketInitialCurrentnessBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountArtifactStoredEnvelope } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';

import type { ResolvedExecutablePluginRuntimeRegistry } from '../../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc')>(),
    callGuardedMachineRpcWithPolicy: machineRpc,
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('./generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: Object.freeze([]),
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: Object.freeze([]),
}));

const socket = installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
afterAll(() => socket.dispose());

const accountId = 'collection-owner';
const retainedRow = {
    rowId: 'task-1',
    revision: 7,
    content: { t: 'plain', v: {} },
    projection: { id: 'task-1', label: 'Keep my task' },
    alreadyStaged: false,
};

it.each(['daemon', 'accountHosted'] as const)('migrates a retained Collection row using a portable install via %s', async (sourceKind) => {
    const homeSuffix = sourceKind.toLowerCase();
    const serverUrl = `https://collection-migration-${homeSuffix}.example.test`;
    const daemonTarget = { serverIdentityId: `srv_collection_migration_${homeSuffix}`, machineId: 'migration-machine' };
    const token = createServedHomeAccountToken(accountId);
    const currentness = createPlainAccountEncryptionCurrentnessFixture();
    setSocketInitialCurrentnessBoundary((url, currentToken) => url === serverUrl && token === currentToken ? currentness : undefined);
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-portable-collection-'));
    const home = createHomeHubArtifactHttpBoundary(accountId);
    const stageRequests: Array<ReturnType<typeof PluginCollectionCandidatePreparationStageRequestV1Schema.parse>> = [];
    function requestData(path: string, body?: unknown) {
        if (path === PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1) {
            return { rows: [retainedRow] };
        }
        if (path === PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1) {
            const stage = PluginCollectionCandidatePreparationStageRequestV1Schema.parse(body);
            stageRequests.push(stage);
            return { results: stage.items.map(() => ({ status: 'staged' })) };
        }
        return null;
    }
    let connection: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
    let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
    let daemonHome: Server | undefined;
    try {
        const { installPortableCollectionMigrationArchive } = await import('../../../../../../cli/src/plugins/daemon/portableCollectionMigration.testkit');
        const { GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH } = await import('../../../../../../cli/src/plugins/install/ui/generatedArtifacts');
        const { collectionId, inventory } = await installPortableCollectionMigrationArchive(happyHomeDir);
        const facts = inventory.releasePublications[0]!.facts;
        const pluginId = facts.ref.pluginId;
        const sourceContract = normalizePluginAccountCollectionContractV1({
            pluginId,
            contribution: {
                id: collectionId,
                schemaVersion: 1,
                schema: {
                    type: 'object',
                    properties: { id: { type: 'string', maxLength: 256 }, label: { type: 'string' } },
                    required: ['id', 'label'],
                    additionalProperties: false,
                },
                rowIdField: 'id',
                identityFields: [],
                serverReadable: ['id', 'label'],
                indexes: [],
                uiQueries: [],
                relations: [],
                migrations: [],
            },
        });
        // The Home already holds the exact target archive links, published while that release was selected.
        const hosted = new Map<string, ReturnType<typeof PluginAvailabilityUiArtifactReadActionOutputV1Schema.parse>>();
        if (sourceKind === 'accountHosted') {
            const hostedSource = inventory.accountExecutableSources?.[0];
            const executable = hostedSource?.artifacts[0];
            if (!hostedSource || !executable) throw new Error('Expected the installed Account executable source');
            const archive = createPluginUiArtifactArchiveV1({
                pluginId,
                artifactGraph: executable.graph,
                files: await Promise.all(executable.graph.files.map(async ({ relativePath }) => ({
                    relativePath,
                    bytes: await readFile(join(hostedSource.installedRoot, GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH, relativePath)),
                }))),
            });
            if (!archive) throw new Error('Expected the verified Account executable archive');
            const stored = await createAccountArtifactStoredEnvelope({
                mode: 'plain',
                header: archive.header,
                body: { body: encodePluginUiArtifactArchiveBodyV1(archive.body) },
            });
            if (!stored) throw new Error('Expected the Account executable envelope');
            // Leave the first installed platform unhosted. The available platforms share one graph.
            executable.slots.slice(1).forEach((slot, index) => {
                hosted.set(slot.platform, PluginAvailabilityUiArtifactReadActionOutputV1Schema.parse({
                    link: {
                        release: facts.ref,
                        contributionId: slot.contributionId,
                        artifactId: slot.artifactId,
                        tier: slot.tier,
                        platform: slot.platform,
                        accountArtifactId: `00000000-0000-4000-8000-00000000000${index + 1}`,
                        artifactDigest: slot.artifactDigest,
                        hostUiApiRange: slot.hostUiApiRange,
                    },
                    artifact: { ...stored, headerVersion: 1, bodyVersion: 1, seq: 0 },
                }));
            });
        }
        const features = createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId: daemonTarget.serverIdentityId } },
        });
        connection = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl, serverIdentityId: daemonTarget.serverIdentityId, accountId,
                accountMode: 'plain', encryptionCurrentness: () => currentness, credentials: { token } }],
            route: async ({ path, url, method, accountId: requester, body, headers }) => {
                if (path === '/v1/features') return Response.json(features);
                if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.uiArtifact.read']) {
                    expect(requester).toBe(accountId);
                    const read = PluginAvailabilityUiArtifactReadActionInputV1Schema.parse(body);
                    const target = hosted.get(read.platform);
                    if (!target || target.link.artifactId !== read.artifactId || target.link.contributionId !== read.contributionId) {
                        return Response.json({}, { status: 404 });
                    }
                    return Response.json(target);
                }
                const data = requestData(path, body);
                return data ? Response.json(data) : home.request(url, {
                    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                });
            },
        });
        recordAccountStoredContentServerRequirements({
            serverUrl,
            requirements: features.capabilities.accountStoredContentCompatibility,
        });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the restored Account scope');
        const isCurrent = () => true;
        const source = { release: { pluginId, version: '1.0.0' }, collectionContracts: [sourceContract] };

        if (sourceKind === 'daemon') {
            // CLI declaration admission reads the signed-in Home through its own HTTP transport.
            daemonHome = createServer(async (request, response) => {
                try {
                    const chunks: Buffer[] = [];
                    for await (const chunk of request) chunks.push(chunk);
                    const reply = await home.request(new URL(request.url ?? '/', serverUrl), {
                        method: request.method,
                        body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined,
                    });
                    response.writeHead(reply.status, Object.fromEntries(reply.headers)).end(await reply.text());
                } catch (error) {
                    response.writeHead(500).end(String(error));
                }
            });
            await once(daemonHome.listen(0, '127.0.0.1'), 'listening');
            const address = daemonHome.address();
            if (!address || typeof address === 'string') throw new Error('Expected the daemon Home HTTP port');
            const { resolveExecutablePluginRuntimeRegistry } = await import('../../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
            const { buildPluginProjectionV2 } = await import('../../../../../../cli/src/plugins/projection/registry/projection/v2');
            const { createDaemonPluginCollectionCandidatePreparationHandler } = await import('../../../../../../cli/src/rpc/handlers/daemonPluginCollectionCandidatePreparation');
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                pluginIds: [pluginId],
                resolveCurrentMachineId: () => daemonTarget.machineId,
                resolveCurrentMachineExecutionOriginContext: async () => daemonTarget,
                accountStorageDependencies: {
                    readCredentials: async () => ({ token: accountId, encryption: null }),
                    isCurrentAccount: credentials => credentials.token === accountId,
                    resolveAccountScopeKey: () => accountId,
                    resolveBaseUrl: () => `http://127.0.0.1:${address.port}`,
                    resolveAccountEncryptionCurrentness: async () => createPlainAccountEncryptionCurrentnessFixture(),
                    http: {
                        async get(url) {
                            if (new URL(url).pathname === '/v1/account/encryption') {
                                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                            }
                            throw new Error(`Unexpected daemon Collection GET ${url}`);
                        },
                        async post(url, body) {
                            const data = requestData(new URL(url).pathname, JSON.parse(body));
                            if (data) return { status: 200, data };
                            throw new Error(`Unexpected daemon Collection POST ${url}`);
                        },
                    },
                },
            });
            const registry = runtime;
            expect(await registry.activatePluginsForValidation([pluginId])).toEqual([{ pluginId, diagnostics: [] }]);
            const origin = await registry.resolveCurrentPluginExecutionOrigin?.(pluginId);
            if (!origin) throw new Error('Expected a committed daemon execution origin');
            const projection = buildPluginProjectionV2({
                registry: registry.contributes,
                generation: registry.generation,
                pluginExecutionOriginsByPluginId: { [pluginId]: origin },
                pluginUiHostRuntime: { reactNativeBundles: { hostRuntime: { hostUiApiVersion: PLUGIN_UI_HOST_API_VERSION_V1 } } },
            });
            const materialization = projectPluginMachineMaterializationReportFactsV1({
                ...inventory.materializations[0]!,
                ...daemonTarget,
            });
            const { createPluginAccountAvailabilityReader } = await import('./reader');
            const reader = createPluginAccountAvailabilityReader({
                scope: accountLifetime.scope,
                snapshot: {
                    availabilityCursor: 1,
                    intentReads: [],
                    releases: [facts],
                    materializations: [materialization],
                    snapshots: [{ ...daemonTarget, materializations: [materialization] }],
                },
            });
            const { resolveCandidateCollectionReleaseExecution } = await import('./candidateCollectionReleaseExecution');
            const execution = resolveCandidateCollectionReleaseExecution({
                target: { availabilityCursor: 1, facts },
                projection,
                reader,
                accountLifetime,
                daemon: { serverId: accountLifetime.scope.serverId, ...daemonTarget },
                isCurrent,
            });
            expect(execution.kind).toBe('available');
            if (execution.kind !== 'available') return;

            const dispatch = createDaemonPluginCollectionCandidatePreparationHandler({
                resolveCurrentTarget: async () => daemonTarget,
                acquireRuntimeRegistryLease: async () => ({ registry, release: async () => {} }),
            });
            machineRpc.mockImplementation(async ({ method, payload, signal }) => {
                expect(method).toBe(RPC_METHODS.DAEMON_PLUGIN_COLLECTION_CANDIDATE_PREPARATION_EXECUTE);
                return await dispatch(payload, { signal });
            });
            const { createDaemonCandidateCollectionReleasePreparation } = await import('./daemonCandidateCollectionPreparation');
            await expect(createDaemonCandidateCollectionReleasePreparation({ execution: execution.source }).prepare({
                source,
                target: { release: facts.ref, collectionContracts: facts.collectionContracts },
                accountLifetime,
                isCurrent,
            })).resolves.toMatchObject({ kind: 'prepared' });
        } else {
            const servedHome = connection;
            const { createActivePluginAccountHostedArtifactReader } = await import('@/sync/api/plugins/availability/activePluginAccountHostedArtifactRead');
            const {
                createCandidatePluginCollectionMigrationArtifactLoader,
                resolveCandidatePluginCollectionMigrationArtifactAccountHostedTarget,
            } = await import('./candidateCollectionMigrationArtifact');
            const reader = createActivePluginAccountHostedArtifactReader();
            const target = await resolveCandidatePluginCollectionMigrationArtifactAccountHostedTarget({
                accountLifetime,
                isCurrent,
                facts,
                reader: {
                    ...reader,
                    async readTarget(input) {
                        const read = await reader.readTarget(input);
                        if (hosted.has(input.slot.platform)) {
                            expect(read.kind === 'available' ? read.kind : read,
                                servedHome.httpRequests.map(({ method, path }) => `${method} ${path}`).join('\n')).toBe('available');
                        }
                        return read;
                    },
                },
            });
            expect(target.kind).toBe('available');
            if (target.kind !== 'available') return;
            const selectedArtifact = target.candidateTarget.artifact;
            expect(hosted.get(selectedArtifact.platform)?.link).toMatchObject({
                release: facts.ref,
                contributionId: selectedArtifact.contributionId,
                artifactId: selectedArtifact.artifactId,
                artifactDigest: selectedArtifact.digest,
                platform: selectedArtifact.platform,
            });
            expect(target.artifact.cacheIdentity).toMatchObject({
                platform: selectedArtifact.platform,
                artifactDigest: selectedArtifact.digest,
            });
            const loaded = await createCandidatePluginCollectionMigrationArtifactLoader().load({
                ...target.artifact, accountLifetime, isCurrent, target: target.candidateTarget,
            });
            expect(loaded.kind === 'available' ? loaded.kind : loaded).toBe('available');
            if (loaded.kind !== 'available') return;
            const { candidate } = loaded;
            try {
                const { createActivePluginCollectionCandidatePreparation } = await import('@/sync/api/plugins/data/candidatePluginCollectionPreparation');
                const targetContract = candidate.collectionContracts[0]!;
                await expect(createActivePluginCollectionCandidatePreparation({
                    candidate: {
                        accountLifetime,
                        binding: {
                            source: { pluginId, collectionId, schemaVersion: sourceContract.schemaVersion, contractDigest: sourceContract.contractDigest },
                            target: facts.collectionContracts[0]!,
                            candidate: { releaseVersion: facts.ref.version, artifactDigest: target.candidateTarget.artifact.digest },
                        },
                        sourceContract,
                        targetContract,
                        collectionMigrations: candidate.collectionMigrations,
                        isCurrent: candidate.isCurrent,
                    },
                }).prepare()).resolves.toEqual({ kind: 'prepared' });
            } finally {
                candidate.dispose();
            }
        }

        expect(stageRequests).toEqual([expect.objectContaining({
            binding: expect.objectContaining({ target: facts.collectionContracts[0] }),
            items: [{
                source: { rowId: 'task-1', revision: 7 },
                target: { content: { t: 'plain', v: {} }, projection: { id: 'task-1', title: 'Keep my task' } },
            }],
        })]);
    } finally {
        machineRpc.mockReset();
        await runtime?.dispose();
        if (daemonHome?.listening) await once(daemonHome.close(), 'close');
        await connection?.dispose();
        setSocketInitialCurrentnessBoundary(() => undefined);
        recordAccountStoredContentServerRequirements({ serverUrl, requirements: undefined });
        await rm(happyHomeDir, { recursive: true, force: true });
    }
});
