import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/compatibilityProjectionV1';
import { PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability/v1';

import {
    FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1,
    normalizePluginAccountCollectionContractV1,
    sealPluginCollectionPrivatePayloadV1,
    normalizePluginAccountCollectionContractsV1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1,
    PluginCollectionCandidatePreparationSourcePageRequestV1Schema,
    type NormalizedPluginAccountCollectionContractV1,
    type PluginCollectionCandidatePreparationBindingV1,
    PluginCollectionCandidatePreparationStageRequestV1Schema} from '@happier-dev/protocol/plugins/data/collectionsV1';
import {
    type PluginDataCollectionsCapabilities,
} from '@happier-dev/protocol/features/payload/capabilities/pluginDataCollectionsCapabilities';
import type { PluginAccountCollectionMigrationRuntimeProjection } from '@happier-dev/plugin-sdk';

import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit';

const secret = new Uint8Array(32).fill(7);
const encryptedAccount = {
    credentials: { token: 'account-token', secret: Buffer.from(secret).toString('base64url') },
    currentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
};

const pluginId = 'example.tasks';

const sourceContract = normalizePluginAccountCollectionContractV1({
    pluginId,
    contribution: {
        id: 'tasks',
        schemaVersion: 1,
        schema: {
            type: 'object',
            properties: {
                id: { type: 'string', maxLength: 256 },
                status: { type: 'string', enum: ['open', 'closed'] },
                title: { type: 'string', maxLength: 256 },
            },
            required: ['id', 'status', 'title'],
            additionalProperties: false,
        },
        rowIdField: 'id',
        identityFields: [],
        serverReadable: ['id', 'status', 'title'],
        indexes: [],
        uiQueries: [],
        relations: [],
        migrations: [],
    },
});

const targetContract = normalizePluginAccountCollectionContractV1({
    pluginId,
    contribution: {
        id: 'tasks',
        schemaVersion: 2,
        schema: {
            type: 'object',
            properties: {
                id: { type: 'string', maxLength: 256 },
                status: { type: 'string', enum: ['open', 'closed'] },
                title: { type: 'string', maxLength: 256 },
                migrated: { type: 'boolean' },
            },
            required: ['id', 'status', 'title', 'migrated'],
            additionalProperties: false,
        },
        rowIdField: 'id',
        identityFields: [],
        serverReadable: ['id', 'status', 'title'],
        indexes: [],
        uiQueries: [],
        relations: [],
        readableSchemaVersions: [1],
        migrations: [{
            id: 'upgrade-v1-to-v2',
            fromSchemaVersion: 1,
            toSchemaVersion: 2,
        }],
    },
});

const binding: PluginCollectionCandidatePreparationBindingV1 = Object.freeze({
    source: Object.freeze({
        pluginId,
        collectionId: sourceContract.collectionId,
        schemaVersion: sourceContract.schemaVersion,
        contractDigest: sourceContract.contractDigest,
    }),
    target: Object.freeze({
        pluginId,
        collectionId: targetContract.collectionId,
        schemaVersion: targetContract.schemaVersion,
        contractDigest: targetContract.contractDigest,
    }),
    candidate: Object.freeze({
        releaseVersion: '2.0.0',
        artifactDigest: `sha256:${'a'.repeat(64)}`,
    }),
});

const sourceRow = Object.freeze({
    rowId: 'task-1',
    revision: 7,
    alreadyStaged: false,
    content: Object.freeze({ t: 'plain' as const, v: Object.freeze({}) }),
    projection: Object.freeze({
        id: 'task-1',
        status: 'open',
        title: 'Prepare before selecting',
    }),
});

const secondSourceRow = Object.freeze({
    rowId: 'task-2',
    revision: 8,
    alreadyStaged: false,
    content: Object.freeze({ t: 'plain' as const, v: Object.freeze({}) }),
    projection: Object.freeze({
        id: 'task-2',
        status: 'closed',
        title: 'Prepare the second row',
    }),
});

type PreparationHarnessOptions = Readonly<{
    sourcePage?: (binding: PluginCollectionCandidatePreparationBindingV1) => Promise<Response>;
    onMigrate?: () => void;
    expectedSourceRevision?: number;
    stageResponse?: (init?: RequestInit) => Promise<Response> | Response;
    collectionLimits?: PluginDataCollectionsCapabilities;
    encryptedAccount?: typeof encryptedAccount;
}>;

function collectionFeatures(limits: PluginDataCollectionsCapabilities) {
    return {
        status: 'ready' as const,
        features: FeaturesResponseSchema.parse({
            features: {},
            capabilities: { pluginDataCollections: limits },
        }),
    };
}

function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function createLifetime(): Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    retire(): void;
}> {
    let current = true;
    const listeners = new Set<() => void>();
    return Object.freeze({
        lifetime: Object.freeze({
            scope: Object.freeze({ serverId: 'server-a', accountId: 'account-a' }),
            isCurrent: () => current,
            onRetire: (listener: () => void) => {
                listeners.add(listener);
                return Object.freeze({ dispose: () => listeners.delete(listener) });
            },
        }),
        retire: () => {
            current = false;
            for (const listener of [...listeners]) listener();
        },
    });
}

async function loadPreparationHarness(options: PreparationHarnessOptions = {}) {
    vi.resetModules();
    const account = createLifetime();
    let candidateCurrent = true;
    const getCachedServerFeaturesSnapshot = vi.fn(() => options.collectionLimits
        ? collectionFeatures(options.collectionLimits)
        : null);
    const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
        if (path === '/v1/account/encryption/currentness') {
            return jsonResponse(options.encryptedAccount?.currentness ?? createPlainAccountEncryptionCurrentnessFixture());
        }
        if (path === '/v1/plugins/data/candidate-preparation/source-page') {
            return options.sourcePage
                ? await options.sourcePage(JSON.parse(String(init?.body)).binding)
                : jsonResponse({ rows: [sourceRow] });
        }
        if (path === '/v1/plugins/data/candidate-preparation/stage') {
            if (options.stageResponse) return await options.stageResponse(init);
            const body = JSON.parse(String(init?.body)) as { items: readonly unknown[] };
            return jsonResponse({ results: body.items.map(() => ({ status: 'staged' })) });
        }
        if (path === '/v1/plugins/data/candidate-preparation/retire') {
            return jsonResponse({ status: 'retired' });
        }
        throw new Error(`Unexpected request path: ${path}`);
    });

    vi.doMock('@/sync/domains/server/serverRuntime', () => ({
        getActiveServerHomeCarrier: () => null,
        getActiveServerSnapshot: () => ({
            serverId: 'server-a',
            serverUrl: 'https://server.example',
            generation: 4,
        }),
    }));
    vi.doMock('@/sync/api/capabilities/serverFeaturesClient', () => ({
        getCachedServerFeaturesSnapshot,
    }));
    vi.doMock('@/sync/api/session/apiSocket', () => ({ apiSocket: { request: vi.fn() } }));
    vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
        captureServerRequestAuthorityForServerAccountScope: async () => ({
            scope: account.lifetime.scope,
            context: { token: 'account-token', targetServerUrl: 'https://server.example',
                credentials: options.encryptedAccount?.credentials },
            request,
        }),
    }));

    const { recordAccountStoredContentServerRequirements } = await import(
        '@/sync/http/accountStoredContentCompatibility'
    );
    recordAccountStoredContentServerRequirements({
        serverUrl: 'https://server.example',
        requirements: {
            v: 1,
            minimumProtocolVersion: 2,
            currentProtocolVersion: 3,
            declarationTransport: 'http-header-and-socket-auth-v1',
        },
    });
    const preparation = await import('./candidatePluginCollectionPreparation');
    const migrate = vi.fn((value: Readonly<Record<string, unknown>>, context?: Readonly<{ currentRevision: number }>) => {
        options.onMigrate?.();
        return {
            ...value,
            migrated: options.expectedSourceRevision === undefined || context?.currentRevision === options.expectedSourceRevision,
        };
    });
    const collectionMigrations: PluginAccountCollectionMigrationRuntimeProjection = Object.freeze({
        tasks: Object.freeze([Object.freeze({
            id: 'upgrade-v1-to-v2',
            fromSchemaVersion: 1,
            toSchemaVersion: 2,
            migrate,
        })]),
    });

    const createOperation = (
        source: NormalizedPluginAccountCollectionContractV1,
        target: NormalizedPluginAccountCollectionContractV1,
    ) => preparation.createActivePluginCollectionCandidatePreparation({
        candidate: {
            accountLifetime: account.lifetime,
            binding: {
                source: { ...binding.source, collectionId: source.collectionId, schemaVersion: source.schemaVersion, contractDigest: source.contractDigest },
                target: { ...binding.target, collectionId: target.collectionId, schemaVersion: target.schemaVersion, contractDigest: target.contractDigest },
                candidate: binding.candidate,
            },
            sourceContract: source,
            targetContract: target,
            collectionMigrations,
            isCurrent: () => candidateCurrent,
        },
    });
    return Object.freeze({
        account,
        request,
        migrate,
        getCachedServerFeaturesSnapshot,
        collectionMigrations,
        setCandidateCurrent: (value: boolean) => { candidateCurrent = value; },
        createOperation,
        createPreparation: preparation.createActivePluginCollectionCandidatePreparation,
        operation: createOperation(sourceContract, targetContract),
    });
}

afterEach(() => {
    vi.doUnmock('@/sync/domains/server/serverRuntime');
    vi.doUnmock('@/sync/api/capabilities/serverFeaturesClient');
    vi.doUnmock('@/sync/api/session/apiSocket');
    vi.doUnmock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('active Plugin Collection candidate preparation', () => {
    it.each(['empty', 'live'] as const)('prepares a populated Collection alongside a changed %s Collection without a chain', async (contents) => {
        const companionId = 'archived-tasks';
        const source = normalizePluginAccountCollectionContractV1({
            pluginId,
            contribution: {
                id: companionId, schemaVersion: 1, schema: sourceContract.schema, rowIdField: 'id', identityFields: [],
                serverReadable: [...sourceContract.serverReadable], indexes: [], uiQueries: [], relations: [], migrations: [],
            },
        });
        const target = normalizePluginAccountCollectionContractV1({
            pluginId,
            contribution: {
                id: companionId, schemaVersion: 2, schema: targetContract.schema, rowIdField: 'id', identityFields: [],
                serverReadable: [...targetContract.serverReadable], indexes: [], uiQueries: [], relations: [], migrations: [],
            },
        });
        const harness = await loadPreparationHarness({
            sourcePage: async (requestBinding) => jsonResponse({
                rows: requestBinding.source.collectionId === companionId && contents === 'empty' ? [] : [sourceRow],
            }),
        });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });
        await expect(harness.createOperation(source, target).prepare()).resolves.toEqual(contents === 'empty'
            ? { kind: 'prepared' }
            : { kind: 'rejected', code: 'collection_candidate_preparation_contract_mismatch' });
        const pages = harness.request.mock.calls.filter(([path]) => path.endsWith('/source-page'));
        expect(pages.map(([, init]) => JSON.parse(String(init?.body)).binding.source.collectionId)).toEqual([
            sourceContract.collectionId, companionId,
        ]);
        const stages = harness.request.mock.calls.filter(([path]) => path.endsWith('/stage'));
        expect(stages.map(([, init]) => JSON.parse(String(init?.body)).binding.target.collectionId)).toEqual([
            targetContract.collectionId,
        ]);
    });

    it('selects a hosted release after staging a migrated row with only the incumbent in the installed cache', async () => {
        const { getInstalledPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
        const { createCandidatePluginCollectionMigrationArtifactLoader } = await import('@/sync/domains/plugins/availability/candidateCollectionMigrationArtifact');
        const { createPluginAccountAvailabilityReader } = await import('@/sync/domains/plugins/availability/reader');
        const { createCandidateCollectionReleaseSelector } = await import('@/sync/domains/plugins/availability/candidateCollectionReleaseSelection');
        const contribution = (contract: NormalizedPluginAccountCollectionContractV1, id = contract.collectionId) => ({
            id, schemaVersion: contract.schemaVersion, schema: contract.schema, rowIdField: contract.rowIdField,
            serverReadable: contract.serverReadable, readableSchemaVersions: contract.readableSchemaVersions,
            indexes: [], migrations: contract.migrations,
        });
        const artifactId = 'tasks-ui';
        const notes = contribution(sourceContract, 'notes');
        const release = (version: string, contract: NormalizedPluginAccountCollectionContractV1) => {
            const ref = { pluginId, version };
            const manifest = PluginPortableReleaseManifestV1Schema.parse({
                schemaVersion: 2, id: pluginId, version, displayName: 'Example tasks',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                contributes: { accountCollections: [{
                    ...contribution(contract),
                    ...(contract.schemaVersion === 2 ? { migrationArtifact: { artifactId, exportName: 'collectionMigrations' } } : {}),
                }, notes] },
            });
            const contracts = normalizePluginAccountCollectionContractsV1({
                pluginId,
                contributions: manifest.contributes.accountCollections,
            });
            return { ref, normalizedManifest: manifest, contracts, refs: contracts.map(
                ({ pluginId, collectionId, schemaVersion, contractDigest }) => ({ pluginId, collectionId, schemaVersion, contractDigest }),
            ) };
        };
        const source = release('1.0.0', sourceContract);
        const target = release(binding.candidate.releaseVersion, targetContract);
        const harness = await loadPreparationHarness({
            sourcePage: async (requestBinding) => jsonResponse({ rows: [requestBinding.source.collectionId === notes.id
                ? { ...sourceRow, rowId: 'retained-note', projection: { ...sourceRow.projection, id: 'retained-note' } }
                : sourceRow] }),
        });
        const intent = { pluginId, enabled: true, offlineUiHosting: 'disabled' as const };
        const currentIntent = { ...intent, desiredVersion: source.ref.version, writableCollections: source.refs, revision: 'intent-1' };
        const nextIntent = { ...intent, desiredVersion: target.ref.version, writableCollections: target.refs, revision: 'intent-2' };
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 4, hostingCapability: { enabled: false }, intent: currentIntent, packageAssets: [], uiArtifacts: [],
            release: {
                ref: source.ref, normalizedManifest: source.normalizedManifest, collectionContracts: source.refs, uiSlots: [],
                archiveDigestSha256: binding.candidate.artifactDigest,
                packageAssetArchive: { archiveDigestSha256: binding.candidate.artifactDigest, resources: [] },
            },
        });
        const reader = createPluginAccountAvailabilityReader({
            scope: harness.account.lifetime.scope,
            snapshot: { availabilityCursor: 4, intentReads: [{ pluginId, response }], materializations: [], snapshots: [] },
        });
        const entry = `react-native/${artifactId}/entry.cjs.bundle`;
        const bytes = new TextEncoder().encode(`module.exports.collectionMigrations = () => ({
            manifest: ${JSON.stringify(target.normalizedManifest)},
            collectionMigrations: { notes: [], tasks: [{
                id: 'upgrade-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2,
                migrate: (row, context) => ({ ...row, migrated: context.currentRevision === ${sourceRow.revision} }),
            }] },
        });`);
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]);
        const artifact = { contributionId: 'tasks', artifactId, platform: 'ios' as const, digest, hostUiApiRange: '^1.0.0' };
        const cacheIdentity = { pluginId, contributionId: artifact.contributionId, artifactId, platform: artifact.platform, artifactDigest: digest };
        const incumbentBytes = new TextEncoder().encode('// incumbent bundle');
        const incumbent = { ...cacheIdentity, artifactDigest: computePluginUiArtifactSha256DigestV1(incumbentBytes) };
        const cache = getInstalledPluginReactNativeBundleCache();
        expect(cache.putInstalledArtifact({ identity: incumbent, bytes: incumbentBytes, format: 'plainJs' }).ok).toBe(true);
        cache.reconcileActiveProjectionIdentities([incumbent]);
        onTestFinished(() => cache.reconcileActiveProjectionIdentities([]));
        const requestBodies = (path: string) => harness.request.mock.calls.filter(([url]) => url === path)
            .map(([, init]) => JSON.parse(String(init?.body)));
        const setIntent = vi.fn()
            .mockResolvedValueOnce({ kind: 'preparationRequired' })
            .mockImplementationOnce(async () => {
                expect(requestBodies(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1)).toMatchObject([{
                    binding: { target: { collectionId: 'tasks' } },
                    items: [{
                        source: { rowId: sourceRow.rowId, revision: sourceRow.revision },
                        target: { content: { t: 'plain', v: { migrated: true } }, projection: sourceRow.projection },
                    }],
                }]);
                expect(cache.readInstalledArtifact(incumbent)?.bytes).toEqual(incumbentBytes);
                expect(cache.readInstalledArtifact(cacheIdentity)).toBeNull();
                return { kind: 'updated', intent: nextIntent };
            });
        const selector = createCandidateCollectionReleaseSelector({
            artifactLoader: createCandidatePluginCollectionMigrationArtifactLoader({
                hostPlatform: 'ios',
                createAccountHostedTargetSource: () => ({ kind: 'accountHosted', fetch: async () => new Map([[entry, bytes]]) }),
            }),
            createPreparation: harness.createPreparation,
            setIntent,
        });
        await expect(selector.select({
            reader, accountLifetime: harness.account.lifetime,
            target: {
                release: target.ref, collectionContracts: target.refs, intent: { ...intent, expectedRevision: currentIntent.revision },
                preparation: {
                    kind: 'direct-ui', candidateTarget: { artifact },
                    artifact: {
                        artifactGraph: {
                            artifactId, tier: 'reactNative', entry, digest,
                            files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
                            builtWith: { bundler: 'esbuild', version: '0.27.2' },
                            executable: { exports: ['collectionMigrations'] },
                            hostUiApiRange: artifact.hostUiApiRange,
                        },
                        cacheIdentity,
                        accountHosted: {},
                    },
                },
            },
        })).resolves.toEqual({ kind: 'selected', intent: nextIntent });
        expect(setIntent).toHaveBeenLastCalledWith(expect.objectContaining({ writableCollections: target.refs }));

        expect(requestBodies(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1)
            .map(body => PluginCollectionCandidatePreparationSourcePageRequestV1Schema.parse(body).binding.source.collectionId))
            .toEqual(['tasks']);
    });

    it('refuses to stage a source row whose key lacks Account authorship', async () => {
        const resourceDataKey = getRandomBytes(32);
        const encryptedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'legacy', purpose: 'collection', dataKey: resourceDataKey, randomBytes: getRandomBytes,
            recipientPublicKey: x25519.getPublicKey(resolveAccountContentSecretKey({ type: 'legacy', secret })),
        }), 'base64');
        const c = sealPluginCollectionPrivatePayloadV1({
            payload: {}, resourceDataKey, randomBytes: getRandomBytes,
            sealedFor: { pluginId, collectionId: sourceContract.collectionId, rowId: sourceRow.rowId, ownerAccountId: 'account-a' },
        });
        const harness = await loadPreparationHarness({
            encryptedAccount,
            sourcePage: async () => jsonResponse({ rows: [{
                ...sourceRow, content: { t: 'encrypted', k: 'collection', c }, encryptedDataKey,
            }] }),
        });
        await expect(harness.operation.prepare()).resolves.toEqual({
            kind: 'rejected', code: 'collection_candidate_preparation_source_invalid',
        });
        expect(harness.migrate).not.toHaveBeenCalled();
    });

    it('stages revision-dependent migration output from the validated physical source row', async () => {
        const harness = await loadPreparationHarness({ expectedSourceRevision: sourceRow.revision });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });
        const stageCall = harness.request.mock.calls.find(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ));
        expect(JSON.parse(String(stageCall?.[1]?.body))).toMatchObject({
            items: [{
                source: { rowId: sourceRow.rowId, revision: sourceRow.revision },
                target: { content: { t: 'plain', v: { migrated: true } } },
            }],
        });
    });

    it('stages only target callback output bound to the exact candidate in one source-page batch', async () => {
        const harness = await loadPreparationHarness({
            sourcePage: async () => jsonResponse({ rows: [sourceRow, secondSourceRow] }),
        });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });
        expect(harness.migrate).toHaveBeenCalledTimes(2);
        expect(harness.migrate).toHaveBeenNthCalledWith(1, {
            id: 'task-1',
            status: 'open',
            title: 'Prepare before selecting',
        }, { currentRevision: sourceRow.revision });
        expect(harness.migrate).toHaveBeenNthCalledWith(2, {
            id: 'task-2',
            status: 'closed',
            title: 'Prepare the second row',
        }, { currentRevision: secondSourceRow.revision });

        const stageCall = harness.request.mock.calls.find(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ));
        expect(stageCall).toBeDefined();
        expect(JSON.parse(String(stageCall?.[1]?.body))).toEqual({
            binding,
            items: [
                {
                    source: { rowId: 'task-1', revision: 7 },
                    target: {
                        content: { t: 'plain', v: { migrated: true } },
                        projection: {
                            id: 'task-1',
                            status: 'open',
                            title: 'Prepare before selecting',
                        },
                    },
                },
                {
                    source: { rowId: 'task-2', revision: 8 },
                    target: {
                        content: { t: 'plain', v: { migrated: true } },
                        projection: {
                            id: 'task-2',
                            status: 'closed',
                            title: 'Prepare the second row',
                        },
                    },
                },
            ],
        });
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/contract'
        ))).toBe(false);
    });

    it('splits one source page at an advertised lower candidate-stage row cap', async () => {
        const maxBatchBytes = measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1(
            PluginCollectionCandidatePreparationStageRequestV1Schema.parse({
                binding,
                items: [
                    {
                        source: { rowId: 'task-1', revision: 7 },
                        target: {
                            content: { t: 'plain' as const, v: { migrated: true } },
                            projection: {
                                id: 'task-1',
                                status: 'open',
                                title: 'Prepare before selecting',
                            },
                        },
                    },
                    {
                        source: { rowId: 'task-2', revision: 8 },
                        target: {
                            content: { t: 'plain' as const, v: { migrated: true } },
                            projection: {
                                id: 'task-2',
                                status: 'closed',
                                title: 'Prepare the second row',
                            },
                        },
                    },
                ],
            }),
        );
        const harness = await loadPreparationHarness({
            sourcePage: async () => jsonResponse({ rows: [sourceRow, secondSourceRow] }),
            collectionLimits: {
                maxRowEncodedBytes: maxBatchBytes,
                maxBatchBytes,
                maxBatchRows: 1,
                maxAccountRows: 100,
                maxAccountBytes: maxBatchBytes,
            },
        });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });
        expect(harness.getCachedServerFeaturesSnapshot).toHaveBeenCalledWith({ serverId: 'server-a' });

        const stageBodies = harness.request.mock.calls
            .filter(([path]) => path === '/v1/plugins/data/candidate-preparation/stage')
            .map(([, init]) => JSON.parse(String(init?.body)));
        expect(stageBodies).toEqual([
            {
                binding,
                items: [{
                    source: { rowId: 'task-1', revision: 7 },
                    target: {
                        content: { t: 'plain', v: { migrated: true } },
                        projection: {
                            id: 'task-1',
                            status: 'open',
                            title: 'Prepare before selecting',
                        },
                    },
                }],
            },
            {
                binding,
                items: [{
                    source: { rowId: 'task-2', revision: 8 },
                    target: {
                        content: { t: 'plain', v: { migrated: true } },
                        projection: {
                            id: 'task-2',
                            status: 'closed',
                            title: 'Prepare the second row',
                        },
                    },
                }],
            },
        ]);
    });

    it('splits one source page at the advertised canonical candidate-stage byte cap', async () => {
        const firstItem = {
            source: { rowId: 'task-1', revision: 7 },
            target: {
                content: { t: 'plain' as const, v: { migrated: true } },
                projection: {
                    id: 'task-1',
                    status: 'open',
                    title: 'Prepare before selecting',
                },
            },
        };
        const secondItem = {
            source: { rowId: 'task-2', revision: 8 },
            target: {
                content: { t: 'plain' as const, v: { migrated: true } },
                projection: {
                    id: 'task-2',
                    status: 'closed',
                    title: 'Prepare the second row',
                },
            },
        };
        const maxBatchBytes = Math.max(
            measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1(
                PluginCollectionCandidatePreparationStageRequestV1Schema.parse({ binding, items: [firstItem] }),
            ),
            measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1(
                PluginCollectionCandidatePreparationStageRequestV1Schema.parse({ binding, items: [secondItem] }),
            ),
        );
        const harness = await loadPreparationHarness({
            sourcePage: async () => jsonResponse({ rows: [sourceRow, secondSourceRow] }),
            collectionLimits: {
                maxRowEncodedBytes: maxBatchBytes,
                maxBatchBytes,
                maxBatchRows: 100,
                maxAccountRows: 100,
                maxAccountBytes: maxBatchBytes,
            },
        });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });

        const stageBodies = harness.request.mock.calls
            .filter(([path]) => path === '/v1/plugins/data/candidate-preparation/stage')
            .map(([, init]) => JSON.parse(String(init?.body)));
        expect(stageBodies).toHaveLength(2);
        expect(stageBodies.map((body) => body.items)).toEqual([
            [firstItem],
            [secondItem],
        ]);
    });

    it('maps a positional sourceChanged stage result to a retryable preparation outcome', async () => {
        const harness = await loadPreparationHarness({
            sourcePage: async () => jsonResponse({ rows: [sourceRow, secondSourceRow] }),
            stageResponse: () => jsonResponse({ results: [{ status: 'sourceChanged' }] }),
            collectionLimits: {
                maxRowEncodedBytes: 2048,
                maxBatchBytes: 4096,
                maxBatchRows: 1,
                maxAccountRows: 100,
                maxAccountBytes: 4096,
            },
        });

        await expect(harness.operation.prepare()).resolves.toEqual({
            kind: 'retryable',
            code: 'source_changed',
        });
        expect(harness.request.mock.calls.filter(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ))).toHaveLength(1);
    });

    it('does not stage or report readiness after Account A retires during a late source-page response', async () => {
        let resolveSourcePage!: (response: Response) => void;
        const sourcePage = new Promise<Response>((resolve) => { resolveSourcePage = resolve; });
        const harness = await loadPreparationHarness({ sourcePage: async () => await sourcePage });

        const pending = harness.operation.prepare();
        await vi.waitFor(() => expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/source-page'
        ))).toBe(true));
        harness.account.retire();
        resolveSourcePage(jsonResponse({ rows: [sourceRow] }));

        await expect(pending).resolves.toEqual({
            kind: 'unavailable',
            code: 'account-scope-changed',
        });
        expect(harness.migrate).not.toHaveBeenCalled();
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ))).toBe(false);
        await vi.waitFor(() => expect(harness.request.mock.calls.some(([path, init]) => (
            path === '/v1/plugins/data/candidate-preparation/retire' && init?.body === JSON.stringify({ binding })
        ))).toBe(true));
    });

    it('does not invoke candidate code or stage an exact source revision the server already staged', async () => {
        const harness = await loadPreparationHarness({
            sourcePage: async () => jsonResponse({
                rows: [{ ...sourceRow, alreadyStaged: true }],
            }),
        });

        await expect(harness.operation.prepare()).resolves.toEqual({ kind: 'prepared' });
        expect(harness.migrate).not.toHaveBeenCalled();
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ))).toBe(false);
    });

    it('does not stage a callback result after the exact candidate generation becomes stale', async () => {
        let setCandidateCurrent!: (value: boolean) => void;
        const harness = await loadPreparationHarness({
            onMigrate: () => setCandidateCurrent(false),
        });
        setCandidateCurrent = harness.setCandidateCurrent;

        await expect(harness.operation.prepare()).resolves.toEqual({
            kind: 'unavailable',
            code: 'candidate_generation_changed',
        });
        expect(harness.migrate).toHaveBeenCalledTimes(1);
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ))).toBe(false);
    });

    it('drains started preparation before retiring the exact binding through captured Account A authority', async () => {
        let resolveSourcePage!: (response: Response) => void;
        const sourcePage = new Promise<Response>((resolve) => { resolveSourcePage = resolve; });
        const harness = await loadPreparationHarness({ sourcePage: async () => await sourcePage });

        const pending = harness.operation.prepare();
        await vi.waitFor(() => expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/source-page'
        ))).toBe(true));
        const retiring = harness.operation.retire();
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/retire'
        ))).toBe(false);
        resolveSourcePage(jsonResponse({ rows: [sourceRow] }));

        await expect(pending).resolves.toEqual({
            kind: 'unavailable',
            code: 'candidate_retired',
        });
        await expect(retiring).resolves.toEqual({ kind: 'retired' });
        expect(harness.migrate).not.toHaveBeenCalled();
        expect(harness.request.mock.calls.some(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/stage'
        ))).toBe(false);
        const retireCall = harness.request.mock.calls.find(([path]) => (
            path === '/v1/plugins/data/candidate-preparation/retire'
        ));
        expect(JSON.parse(String(retireCall?.[1]?.body))).toEqual({ binding });
    });
});
