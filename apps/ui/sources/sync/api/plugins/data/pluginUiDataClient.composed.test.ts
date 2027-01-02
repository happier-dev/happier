import { planSyncActionsFromChanges } from '@/sync/runtime/orchestration/changesPlanner';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@/text';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/plugin-sdk/actions';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import * as React from 'react';
import { defineAccountCollection, type PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { normalizePluginAccountCollectionContractV1, normalizePluginAccountCollectionContractsV1, PluginCollectionContractReadRequestV1Schema,
    PluginCollectionMutationRequestV1Schema, PluginCollectionForgetRequestV1Schema, PluginCollectionGetRequestV1Schema,
    PluginCollectionRowV1Schema, assertPluginCollectionContentEnvelopeForModeV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginAccountCollectionContributionV1Schema } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { CurrentCursorResponseSchema } from '@happier-dev/protocol/changes';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityCollectionWritersClaimActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { serveAccountHomes, createServedHomeAccountToken, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAccountScopedCryptoMaterialSnapshotV1, derivePluginCollectionIdentityTagV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { openPluginCollectionPrivatePayloadV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createDeferred, createPlainAccountEncryptionCurrentnessFixture, createPlainProjectAccountRowListFixture, renderHook } from '@/dev/testkit';
import { createPluginAccountAvailabilityReader, createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { sync } from '@/sync/sync';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createPluginUiAccountStorageScope, createPluginUiDataClient } from './pluginUiDataClient';
import { publishActivePluginCollectionChanges, resetActivePluginCollectionChanges } from './pluginCollectionChangeWatch';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { createActivePluginCollectionClient, createActivePluginCollectionClientForContractRef, prepareCollectionOperation, requestCollectionOperation,
    type ActivePluginCollectionClientV1 } from './activePluginCollectionClient';
import {
    configureConnectedServerSocketBoundary,
    configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
    installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot, setActiveShareableServerUrl } from '@/sync/domains/server/serverRuntime';
import type { Socket } from 'socket.io-client';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { apiSocket } from '@/sync/api/session/apiSocket';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

// The canonical host harness has no packaged native assets. Seed only that
// Package/Expo boundary; declaration admission, Sync and Data stay real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async importOriginal => {
    const base = await importOriginal<typeof import('@/dev/testkit/mocks/bundledPluginUiAssets')>();
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { normalizePluginAccountCollectionContractsV1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: 'example.cold-links',
        version: '1.0.0', displayName: 'Cold links', runtime: { apiVersion: 1 },
        contributes: { accountCollections: [{ id: 'links', schemaVersion: 1,
            schema: { type: 'object', properties: { id: { type: 'string', maxLength: 256 } }, required: ['id'], additionalProperties: false },
            rowIdField: 'id', serverReadable: ['id'], indexes: [{ id: 'by-id', fields: [{ field: 'id', direction: 'asc' }] }],
            uiQueries: [{ id: 'all', indexId: 'by-id', parameters: {}, prefix: [], order: 'asc', pageSize: 10, projectedFields: ['id'] }],
        }] },
    });
    const digest = `sha256:${'a'.repeat(64)}`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'cold', tier: 'reactNative',
        entry: 'react-native/cold/entry.cjs.bundle', digest,
        files: [{ relativePath: 'react-native/cold/entry.cjs.bundle', digest, byteSize: 1 }],
        builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const collectionContracts = normalizePluginAccountCollectionContractsV1({ pluginId: manifest.id,
        contributions: manifest.contributes.accountCollections }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
        ({ pluginId, collectionId, schemaVersion, contractDigest }));
    return { ...base, BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: manifest.displayName,
            packageName: '@happier-dev/plugins-cold-links', normalizedManifest: manifest, artifactGraphs: [graph],
            entriesById: {}, collectionContracts }],
        BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [{ pluginId: manifest.id, releaseVersion: manifest.version,
            artifactId: graph.artifactId, tier: graph.tier, digest: graph.digest, artifactGraph: graph, files: [],
        }] satisfies import('@/sync/domains/plugins/availability/bundledPluginUiArtifactInventory').BundledPluginUiAppArtifactInventory };
});

const pluginId = 'example.links';
const definition = defineAccountCollection({
    id: 'links', schemaVersion: 1,
    schema: defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' }),
    rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [], relations: [],
});
const contract = normalizePluginAccountCollectionContractV1({ pluginId,
    contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(definition.id, definition)),
});
const ref = { pluginId, collectionId: contract.collectionId, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
const manifest = PluginManifestV2Schema.parse({
    schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Links', runtime: { apiVersion: 1 },
    contributes: {}, hostAccess: { required: [{ id: 'account-storage', capability: 'storage.account', reason: 'Store links', scope: { enabled: true } }], optional: [] },
});

const rowReadDefinition = defineAccountCollection({ ...definition,
    indexes: [{ id: 'by-id', fields: [{ field: 'id', direction: 'asc' }] }],
});
const rowReadContract = normalizePluginAccountCollectionContractV1({ pluginId,
    contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(rowReadDefinition.id, rowReadDefinition)),
});

async function withRowReadClient(
    route: (request: ServedHomeRequest) => Response | Promise<Response | undefined> | undefined,
    run: (client: ActivePluginCollectionClientV1, home: Awaited<ReturnType<typeof serveAccountHomes>>) => Promise<void>,
    encryptionCurrentness?: () => AccountEncryptionCurrentnessResponse,
    configuration?: Readonly<{ contract?: typeof rowReadContract; credentials?: AuthCredentials; accountMode?: 'plain' | 'e2ee' }>,
) {
    const boundContract = configuration?.contract ?? rowReadContract;
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://collection-row-reads.test', accountId: 'alice',
        ...(encryptionCurrentness ? { encryptionCurrentness } : {}),
        ...(configuration?.credentials ? { credentials: configuration.credentials, accountMode: configuration.accountMode ?? 'e2ee' } : {}) }],
        route: request => {
            if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                    currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
            }));
            return request.path === '/v1/plugins/data/contract'
                ? Response.json({ access: 'writable', contract: boundContract }) : route(request);
        },
    });
    try {
        recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                declarationTransport: 'http-header-and-socket-auth-v1' },
        });
        if (encryptionCurrentness) {
            const { storage } = await import('@/sync/domains/state/storage');
            await expect.poll(() => storage.getState().isDataReady).toBe(true);
        }
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Home must establish its real Account lifetime');
        const admitted = await createActivePluginCollectionClientForContractRef({ accountLifetime: lifetime,
            ref: { ...ref, contractDigest: boundContract.contractDigest } });
        if (admitted.status !== 'ready') throw new Error('The real contract read must admit the Collection');
        await run(admitted.client, home);
    } finally { await home.dispose(); }
}

describe('broad Collection watch recovery', () => {
    const selection = { kind: 'collection', collectionId: rowReadDefinition.id } as const;
    const query = { index: 'by-id', order: 'asc' } as const;
    const connected = { source: 'connected', changesCatchUp: true } as const;
    const queryResponse = () => Response.json({ rows: [], changeCursor: 1 });

    function bindCollection() {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        const availability = createPluginAccountAvailabilityReaderStore();
        const bind = (accountLifetime: ServerAccountScopeLifetime) => createPluginUiDataClient({
            pluginId, accountLifetime, readAvailability: () => availability.bind(accountLifetime.scope),
        });
        const client = bind(lifetime);
        const publishAvailability = () => availability.replace({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: false },
                intent: { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', revision: 'one',
                    writableCollections: [{ ...ref, contractDigest: rowReadContract.contractDigest }] },
                release: null, uiArtifacts: [],
            } }],
        } });
        return { lifetime, bind, client, collection: client.collection(rowReadDefinition), publishAvailability };
    }

    it.each(['query', 'get'] as const)('B: repeats a %s that failed before dispatch while Availability was missing', async method => {
        const rowRequests = vi.fn();
        await withRowReadClient(request => {
            if (request.path !== '/v1/plugins/data/' + method) return undefined;
            rowRequests();
            return method === 'query' ? queryResponse() : Response.json({ row: null, absenceEpoch: 0 });
        }, async () => {
            const { client, collection, lifetime, publishAvailability } = bindCollection();
            const read = () => method === 'query' ? collection.query(query) : collection.get('link');
            const reread = vi.fn(read);
            const watch = await client.watchAccountData(selection, () => { void reread().catch(() => undefined); });
            try {
                await expect(read()).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable', retryable: true });
                expect(rowRequests).not.toHaveBeenCalled();
                publishAvailability();
                expect(rowRequests).not.toHaveBeenCalled();

                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                expect(reread).toHaveBeenCalledOnce();
                await expect(reread.mock.results[0]!.value).resolves.toEqual(
                    method === 'query' ? expect.objectContaining({ rows: [] }) : null,
                );
                expect(rowRequests).toHaveBeenCalledOnce();
                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                expect(reread).toHaveBeenCalledOnce();
            } finally { watch.dispose(); }
        });
    });

    it('wakes both open watches once when the second return overtakes their failed recovery reads', async () => {
        const failedRecovery = createDeferred<void>();
        const rowRequests = vi.fn();
        let phase: 'away' | 'interrupted-recovery' | 'connected' = 'away';
        await withRowReadClient(async request => {
            if (request.path !== '/v1/plugins/data/query') return undefined;
            rowRequests(phase);
            if (phase === 'connected') return queryResponse();
            if (phase === 'interrupted-recovery') await failedRecovery.promise;
            throw new TypeError('Network request failed');
        }, async () => {
            const { client, collection, lifetime, publishAvailability } = bindCollection();
            publishAvailability();
            const reread = vi.fn(() => collection.query(query));
            const subscribe = () => client.watchAccountData(selection, () => { void reread().catch(() => undefined); });
            const watches = await Promise.all([subscribe(), subscribe()]);
            const returnHome = () => publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
            try {
                await expect(collection.query(query)).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                phase = 'interrupted-recovery';
                returnHome();
                await vi.waitFor(() => expect(rowRequests).toHaveBeenCalledWith('interrupted-recovery'));
                expect(reread).toHaveBeenCalledTimes(2);
                returnHome();
                expect(reread).toHaveBeenCalledTimes(2);
                phase = 'connected';
                failedRecovery.resolve();
                await vi.waitFor(() => expect(reread).toHaveBeenCalledTimes(4));
                await expect(Promise.all(reread.mock.results.slice(2).map(result => result.value)))
                    .resolves.toEqual([expect.objectContaining({ rows: [] }), expect.objectContaining({ rows: [] })]);
                returnHome();
                expect(reread).toHaveBeenCalledTimes(4);
            } finally {
                failedRecovery.resolve();
                watches.forEach(watch => watch.dispose());
            }
        });
    });

    it.each(['success', 'rejected', 'superseded'] as const)('keeps a broad watch quiet after a %s read', async result => {
        const response = createDeferred<void>();
        const rowRequests = vi.fn();
        await withRowReadClient(async request => {
            if (request.path !== '/v1/plugins/data/query') return undefined;
            rowRequests();
            if (result === 'rejected') return Response.json({ error: 'collection_query_invalid' }, { status: 400 });
            if (result === 'superseded' && rowRequests.mock.calls.length === 1) {
                await response.promise;
                throw new TypeError('Network request failed');
            }
            return queryResponse();
        }, async () => {
            const { client, collection, lifetime, publishAvailability } = bindCollection();
            publishAvailability();
            const controller = new AbortController();
            const invalidated = vi.fn();
            const read = collection.query(query, { signal: controller.signal });
            const watch = await client.watchAccountData(selection, invalidated);
            try {
                if (result === 'superseded') {
                    const cancelled = expect(read).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
                    await vi.waitFor(() => expect(rowRequests).toHaveBeenCalledOnce());
                    controller.abort();
                    await expect(collection.query(query)).resolves.toMatchObject({ rows: [] });
                    response.resolve();
                    await cancelled;
                } else if (result === 'rejected') {
                    await expect(read).rejects.toMatchObject({ code: 'collection_query_invalid' });
                } else {
                    await expect(read).resolves.toMatchObject({ rows: [] });
                }
                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                expect(invalidated).not.toHaveBeenCalled();
            } finally {
                response.resolve();
                watch.dispose();
            }
        });
    });

    it('does not wake a broad watch on another Account or Home for a late observer’s failed read', async () => {
        await withRowReadClient(request => {
            if (request.path !== '/v1/plugins/data/query') return undefined;
            throw new TypeError('Network request failed');
        }, async () => {
            const { client, collection, lifetime, bind, publishAvailability } = bindCollection();
            publishAvailability();
            const sameAccount = vi.fn();
            const otherAccount = vi.fn();
            const otherHome = vi.fn();
            // The observing clients only register local watches. The attempted read uses the real signed-in lifetime.
            const observer = (scope: ServerAccountScopeLifetime['scope']) => bind({
                scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
            });
            const read = collection.query(query);
            const watches = await Promise.all([
                client.watchAccountData(selection, sameAccount),
                observer({ ...lifetime.scope, accountId: 'other-account' }).watchAccountData(selection, otherAccount),
                observer({ ...lifetime.scope, serverId: 'other-home' }).watchAccountData(selection, otherHome),
            ]);
            try {
                await expect(read).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                publishHomeAccountChange('other-home', undefined, connected);
                expect(sameAccount).not.toHaveBeenCalled();
                expect(otherHome).not.toHaveBeenCalled();
                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                expect(otherAccount).not.toHaveBeenCalled();
                expect(sameAccount).toHaveBeenCalledOnce();
            } finally { watches.forEach(watch => watch.dispose()); }
        });
    });
});

describe('Collection acquisition cursor publication', () => {
    it('shares overlapping ordinary resolutions of the same admitted Collection contract', async () => {
        await withRowReadClient(() => undefined, async (_client, home) => {
            const count = () => home.requests.filter(request => request.path === '/v1/plugins/data/contract').length;
            const requestedRef = { ...ref, contractDigest: rowReadContract.contractDigest };
            const before = count();
            const results = await Promise.all(Array.from({ length: 3 }, () =>
                createActivePluginCollectionClientForContractRef({ ref: requestedRef })));
            expect(results).toHaveLength(3);
            expect(results.every(result => result.status === 'ready' && result.access === 'writable')).toBe(true);
            expect(count() - before).toBe(1);

            await expect(createActivePluginCollectionClientForContractRef({ ref: requestedRef }))
                .resolves.toMatchObject({ status: 'ready', access: 'writable' });
            expect(count() - before).toBe(2);
        });
    });

    it('repeats only the failed mounted get on its Home reconnect', async () => {
        const reads = vi.fn();
        let homeAway = true;
        await withRowReadClient(request => {
            if (request.path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 1, changesFloor: 0 }));
            if (request.path !== '/v1/plugins/data/get') return undefined;
            const { rowId } = PluginCollectionGetRequestV1Schema.parse(request.body);
            reads(rowId);
            if (homeAway && rowId === 'link') throw new TypeError('Network request failed');
            return Response.json({ row: null, absenceEpoch: 0 });
        }, async () => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            const collectionRef = { ...ref, contractDigest: rowReadContract.contractDigest };
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'disabled', revision: 'one',
                        writableCollections: [collectionRef] },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: manifest, collectionContracts: [collectionRef], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const collection = createPluginUiDataClient({ pluginId, accountLifetime: lifetime, readAvailability }).collection(rowReadDefinition);
            const reread = vi.fn(() => collection.get('link'));
            const watch = collection.watch({ kind: 'row', rowId: 'link' }, () => { void reread().catch(() => undefined); });
            const other = vi.fn();
            const otherWatch = collection.watch({ kind: 'row', rowId: 'other' }, other);
            try {
                await expect(collection.get('link')).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                await expect(collection.get('other')).resolves.toBeNull();
                expect(reads.mock.calls).toEqual([['link'], ['other']]);
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const connected = { source: 'connected', changesCatchUp: true } as const;
                homeAway = false;
                reads.mockClear();
                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                await vi.waitFor(() => expect(reread).toHaveBeenCalledOnce());
                await expect(reread.mock.results[0]!.value).resolves.toBeNull();
                expect(reads.mock.calls).toEqual([['link']]);
                publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
                expect(reread).toHaveBeenCalledOnce();
                expect(other).not.toHaveBeenCalled();
            } finally { watch.dispose(); otherWatch.dispose(); }
        });
    });

    it('binds sharing to the active Account transport and preserves the server revocation refusal', async () => {
        let revoked = false;
        await withRowReadClient(request => {
            if (request.path === '/v1/plugins/data/sharing/put') return Response.json({
                error: 'collection_quota_incompatible', dimension: 'maxRowEncodedBytes', effectiveMaximum: 4096,
            }, { status: 409 });
            if (request.path !== '/v1/plugins/data/sharing/get') return undefined;
            expect(request.accountId).toBe('alice');
            expect(request.body).toMatchObject({ ownerAccountId: 'bob', rowId: 'link', readerContext: {
                pluginId, collectionId: rowReadContract.collectionId, contractDigest: rowReadContract.contractDigest } });
            return revoked ? Response.json({ error: 'collection_access_forbidden' }, { status: 403 })
                : Response.json({ pluginId, collectionId: rowReadContract.collectionId, ownerAccountId: 'bob', rowId: 'link',
                    access: 'edit', encryptionMode: 'plain', encryptedDataKey: null,
                    row: { rowId: 'link', revision: 1, content: { t: 'plain', v: {} }, projection: { id: 'link' } } });
        }, async (client, home) => {
            await expect(client.sharing.get({ ownerAccountId: 'bob', rowId: 'link' })).resolves.toEqual({
                ownerAccountId: 'bob', rowId: 'link', revision: 1, access: 'edit', value: { id: 'link' } });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the active Account lifetime');
            const releaseManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: {
                accountCollections: [projectPluginAccountCollectionDeclaration(rowReadDefinition.id, rowReadDefinition)],
            } });
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'disabled', revision: 'one',
                        writableCollections: [{ ...ref, contractDigest: rowReadContract.contractDigest }] },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: releaseManifest, collectionContracts: [{ ...ref, contractDigest: rowReadContract.contractDigest }], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const { createHostedWebAccountDataBridge } = await import('./hostedWebAccountDataBridge');
            const bridge = createHostedWebAccountDataBridge({ dataClient: createPluginUiDataClient({
                pluginId, accountLifetime: lifetime, readAvailability }), publish: () => undefined });
            const hostedRead = () => bridge.handle({ kind: 'data', operation: 'collection.sharing.get',
                definition: PluginAccountCollectionContributionV1Schema.parse(
                    projectPluginAccountCollectionDeclaration(rowReadDefinition.id, rowReadDefinition)),
                arguments: [{ ownerAccountId: 'bob', rowId: 'link' }] });
            await expect(hostedRead()).resolves.toMatchObject({ kind: 'data', value: {
                ownerAccountId: 'bob', rowId: 'link', access: 'edit', value: { id: 'link' } } });
            const sharedEdit = { ownerAccountId: 'bob', value: { id: 'link' }, expectedRevision: 1 };
            await expect(client.sharing.put(sharedEdit)).rejects.toMatchObject({ name: 'PluginError',
                code: 'collection_quota_incompatible', details: { error: 'collection_quota_incompatible',
                    dimension: 'maxRowEncodedBytes', effectiveMaximum: 4096, outcome: 'refused' } });
            await expect(bridge.handle({ kind: 'data', operation: 'collection.sharing.put',
                definition: PluginAccountCollectionContributionV1Schema.parse(
                    projectPluginAccountCollectionDeclaration(rowReadDefinition.id, rowReadDefinition)),
                arguments: [sharedEdit] })).resolves.toMatchObject({ kind: 'error', error: {
                    code: 'collection_quota_incompatible', details: { dimension: 'maxRowEncodedBytes', effectiveMaximum: 4096 } } });
            revoked = true;
            await expect(client.sharing.get({ ownerAccountId: 'bob', rowId: 'link' }))
                // No sentence of its own: a page shows its plugin's text for the code instead.
                .rejects.toMatchObject({ name: 'PluginError', code: 'collection_access_forbidden', message: 'collection_access_forbidden',
                    details: { error: 'collection_access_forbidden', outcome: 'refused' } });
            await expect(hostedRead()).resolves.toMatchObject({ kind: 'error', error: { code: 'collection_access_forbidden' } });
            bridge.dispose();
            expect(home.requests.filter(request => request.path === '/v1/plugins/data/sharing/get')).toHaveLength(6);
        });
    });

    it('opens promoted owner rows and preserves their resource key through ordinary writes and measurement', async () => {
        const secret = new Uint8Array(32).fill(7);
        const material = { type: 'legacy' as const, secret };
        const sharedDefinition = defineAccountCollection({ ...rowReadDefinition,
            schema: defineProtocolObject({ id: defineProtocolString(), note: defineProtocolString() }, { policy: 'closed' }) });
        const sharedContract = normalizePluginAccountCollectionContractV1({ pluginId,
            contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(sharedDefinition.id, sharedDefinition)) });
        const currentness: AccountEncryptionCurrentnessResponse = { mode: 'e2ee', version: 8,
            signingKeyFingerprint: 'signing-key-8', contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint),
            updatedAt: 12, recipientEnvelopeReadiness: { status: 'available' } };
        const resourceDataKey = new Uint8Array(32).fill(29);
        const value = { id: 'link', note: 'private' };
        const encoded = encodePluginCollectionLogicalValueV1({ writePolicy: null, contract: sharedContract,
            isValidLogicalValue: candidate => typeof candidate.id === 'string', value,
            encryptionMode: 'e2ee', material, resourceDataKey, ownerAccountId: 'alice', randomBytes: length => new Uint8Array(length).fill(31) });
        if (encoded.status !== 'encoded') throw new Error('Expected resource fixture to seal');
        const encryptedDataKey = Buffer.from(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'collection', dataKey: resourceDataKey,
            contentRoot: deriveAccountContentRootV2(secret),
            randomBytes: length => new Uint8Array(length).fill(37) })).toString('base64');
        const row = { rowId: 'link', revision: 1, content: encoded.content, projection: encoded.projection, encryptedDataKey };
        await withRowReadClient(request => {
            if (request.path.endsWith('/get')) return Response.json({ row, absenceEpoch: 0 });
            if (request.path.endsWith('/query')) return Response.json({ rows: [row], changeCursor: 19 });
            if (request.path.endsWith('/mutate')) {
                const mutation = PluginCollectionMutationRequestV1Schema.parse(request.body);
                const put = mutation.operations[0];
                if (put?.kind !== 'put' || put.content.t !== 'encrypted') throw new Error('Expected encrypted put');
                expect(put.content).toMatchObject({ t: 'encrypted', k: 'collection' });
                expect(openPluginCollectionPrivatePayloadV1({ ciphertext: put.content.c,
                    material: { type: 'dataKey', machineKey: resourceDataKey } })).toEqual({ note: 'changed' });
                return Response.json({ status: 'updated', results: [{ rowId: 'link', revision: 2, deleted: false }], changeCursor: 20 });
            }
            return undefined;
        }, async (client, home) => {
            await expect(client.get('link')).resolves.toEqual({ status: 'ready',
                row: { rowId: 'link', revision: 1, value }, absenceEpoch: 0 });
            await expect(client.query({ indexId: 'by-id', order: 'asc' })).resolves.toMatchObject({ status: 'ready', rows: [{ value }] });
            const operations = [{ kind: 'put' as const, value: { ...value, note: 'changed' }, expectedRevision: 1 }];
            await expect(client.measureBatch(operations)).resolves.toMatchObject({ status: 'ready' });
            await expect(client.mutate(operations)).resolves.toMatchObject({ status: 'updated' });
            expect(home.requests.filter(request => request.path.endsWith('/mutate'))).toHaveLength(1);
        }, () => currentness, { contract: sharedContract,
            credentials: { token: createServedHomeAccountToken('alice'), secret: Buffer.from(secret).toString('base64url') } });
    });

    it('covers an external plugin observation and later dependencies without silencing another binding', async () => {
        let cursor = 42;
        const overlappingReadStarted = createDeferred<void>();
        const overlappingReadRelease = createDeferred<void>();
        let overlap = false;
        await withRowReadClient(async request => {
            if (request.path !== '/v1/plugins/data/query') return undefined;
            const snapshotCursor = cursor;
            if (overlap && request.body !== null && typeof request.body === 'object' && 'limit' in request.body && request.body.limit === 2) {
                overlappingReadStarted.resolve(); await overlappingReadRelease.promise;
            }
            return Response.json({ rows: [], changeCursor: snapshotCursor });
        }, async (_client, home) => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            const releaseManifest = PluginManifestV2Schema.parse({ ...manifest, contributes: {
                accountCollections: [projectPluginAccountCollectionDeclaration(rowReadDefinition.id, rowReadDefinition)],
            } });
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'disabled', revision: 'one',
                        writableCollections: [{ ...ref, contractDigest: rowReadContract.contractDigest }] },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: releaseManifest, collectionContracts: [{ ...ref, contractDigest: rowReadContract.contractDigest }], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const scope = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability });
            const collection = scope.collection(rowReadDefinition);
            const invalidated = vi.fn();
            const membership = collection.watch({ index: 'by-id', prefix: ['link'], order: 'asc' }, invalidated);
            const otherBinding = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability });
            const otherInvalidated = vi.fn();
            const other = otherBinding.collection(rowReadDefinition).watch({ index: 'by-id', order: 'asc' }, otherInvalidated);
            let dependency: ReturnType<typeof collection.watch> | undefined;
            const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
            const hint = { pluginDomain: 'dataCollection' as const, pluginId, collectionId: rowReadDefinition.id,
                contractDigest: rowReadContract.contractDigest, revision: 1, full: true as const };
            const notice = (changeCursor: number) => ({ cursor: changeCursor, kind: 'pluginDomain',
                entityId: buildPluginDomainAccountChangeEntityId(hint), changedAt: changeCursor, hint });
            const { encodePluginCollectionIndexSortKeyV1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
            const preciseNotice = (changeCursor: number, previousCursor: number, rowId: string) => {
                const { full: _full, ...base } = hint;
                const key = [...encodePluginCollectionIndexSortKeyV1({ rowId,
                    fields: [{ kind: 'string', value: rowId, direction: 'asc' }] })]
                    .map(byte => byte.toString(16).padStart(2, '0')).join('');
                const precise = { ...base, rowIds: [rowId], indexChanges: { previousCursor, keys: [{ indexId: 'by-id', key }] } };
                return { ...notice(changeCursor), entityId: buildPluginDomainAccountChangeEntityId(precise), hint: precise };
            };
            try {
                await collection.query({ index: 'by-id', prefix: ['link'], order: 'asc' });
                dependency = scope.collection(rowReadDefinition).watch({ kind: 'row', rowId: 'link' }, invalidated);
                const before = home.requests.length;
                publishActivePluginCollectionChanges([notice(40)]);
                expect(invalidated).not.toHaveBeenCalled();
                expect(otherInvalidated).toHaveBeenCalledTimes(1);
                expect(home.requests).toHaveLength(before);
                other.dispose();
                publishActivePluginCollectionChanges(Array.from({ length: 1_000 }, (_, index) => preciseNotice(43 + index, 42 + index, 'other')));
                expect(invalidated).not.toHaveBeenCalled();
                cursor = 1_043;
                publishActivePluginCollectionChanges([preciseNotice(1_043, 1_042, 'link')]);
                expect(invalidated).toHaveBeenCalledTimes(2); // One wake for each real observation.
                publishActivePluginCollectionChanges([preciseNotice(1_043, 1_042, 'link')]);
                expect(invalidated).toHaveBeenCalledTimes(2);
                publishActivePluginCollectionChanges([preciseNotice(1_045, 1_044, 'other')]);
                expect(invalidated).toHaveBeenCalledTimes(4); // Missing predecessor must remain conservative.
                const changedContract = preciseNotice(1_046, 1_045, 'other');
                publishActivePluginCollectionChanges([{ ...changedContract, hint: { ...changedContract.hint, contractDigest: 'b'.repeat(43) } }]);
                expect(invalidated).toHaveBeenCalledTimes(6);
                expect(home.requests).toHaveLength(before);
                // Distinct page sizes share one selector, but not one physical
                // request. One acquired snapshot must release this observer
                // even while its other initial read is still pending.
                const parallel = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability }).collection(rowReadDefinition);
                const parallelInvalidated = vi.fn();
                const parallelWatch = parallel.watch({ index: 'by-id', prefix: ['link'], order: 'asc' }, parallelInvalidated);
                overlap = true;
                const first = parallel.query({ index: 'by-id', prefix: ['link'], order: 'asc', limit: 1 });
                const second = parallel.query({ index: 'by-id', prefix: ['link'], order: 'asc', limit: 2 });
                try {
                    await overlappingReadStarted.promise;
                    await first;
                    publishActivePluginCollectionChanges([preciseNotice(1_047, 1_046, 'link')]);
                    expect(parallelInvalidated).toHaveBeenCalledTimes(1);
                    overlappingReadRelease.resolve(); await second;
                    expect(parallelInvalidated).toHaveBeenCalledTimes(1);
                } finally { overlappingReadRelease.resolve(); parallelWatch.dispose(); await Promise.allSettled([first, second]); }
            } finally { membership.dispose(); dependency?.dispose(); other.dispose(); }
        });
    });
});

describe('Collection raw read acquisition after caller admission', () => {
    it('refreshes Plain identity tags while Data operations borrow admission and re-admit after a server mode refusal', async () => {
        let currentness: AccountEncryptionCurrentnessResponse = createPlainAccountEncryptionCurrentnessFixture();
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        try {
            await withRowReadClient(request => {
                if (request.path === '/v1/artifacts' || request.path === '/v1/machines') return Response.json([]);
                if (request.path === '/v1/friends') return Response.json({ friends: [] });
                if (request.path === '/v2/sessions' || request.path === '/v2/sessions/active' || request.path === '/v2/sessions/query') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
                }
                if (request.path === '/v2/session-organization') return Response.json({ error: 'Not found' }, { status: 404 });
                if (request.path === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
                if (request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
                const row = PluginCollectionRowV1Schema.parse({ rowId: 'same', revision: 1,
                    content: { t: 'plain', v: {} }, projection: { id: 'same' } });
                if (request.path === '/v1/plugins/data/get' || request.path === '/v1/plugins/data/query') {
                    // The external Data server uses this same Protocol guard
                    // against persisted mode before returning any row content.
                    try { assertPluginCollectionContentEnvelopeForModeV1(row.content, currentness.mode); }
                    catch { return Response.json({ error: 'collection_content_mode_mismatch' }, { status: 409 }); }
                }
                if (request.path === '/v1/plugins/data/get') {
                    const input = PluginCollectionGetRequestV1Schema.parse(request.body);
                    return Response.json({ row: input.rowId === 'new' ? null : row, absenceEpoch: 2 });
                }
                if (request.path === '/v1/plugins/data/query') return Response.json({ rows: [row], changeCursor: 9 });
                if (request.path === '/v1/plugins/data/mutate') {
                    const mutation = PluginCollectionMutationRequestV1Schema.parse(request.body);
                    try {
                        for (const operation of mutation.operations) {
                            if (operation.kind === 'put') assertPluginCollectionContentEnvelopeForModeV1(operation.content, currentness.mode);
                        }
                    } catch { return Response.json({ error: 'collection_content_mode_mismatch' }, { status: 409 }); }
                    expect(mutation.operations[0]).toMatchObject({ kind: 'put', content: { t: 'plain' } });
                    if (mutation.operations[0]?.rowId === 'new') expect(mutation.operations[0]).toMatchObject({ expectedAbsenceEpoch: 2 });
                    return Response.json({ status: 'updated', changeCursor: 10,
                        results: [{ rowId: mutation.operations[0]!.rowId, revision: 2, deleted: false }] });
                }
                return undefined;
            }, async (client, home) => {
                const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
                if (!credentials) throw new Error('Expected the restored Home credentials');
                const binding = apiSocket.getAccountEncryptionObservationBinding(credentials);
                if (!binding) throw new Error('Expected the admitted Account socket observation');
                await binding.read();
                const currentnessCount = () => home.httpRequests.filter(request => request.path === '/v1/account/encryption/currentness').length;
                const warmReads = currentnessCount();
                const { resolveAccountStorageContext } = await import('@/sync/encryption/accountStorageContext');
                for (let index = 0; index < 200; index++) {
                    await expect(resolveAccountStorageContext(credentials, { encryption: null, usage: 'identity' }))
                        .resolves.toEqual({ mode: 'plain', encryption: null });
                }
                expect.soft(currentnessCount() - warmReads).toBe(0);
                const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
                invalidateAccountEncryptionModeCache({ serverId: binding.serverId });
                expect(binding.peek()).toBeNull();
                const beforeColdReads = currentnessCount();
                const cold = await Promise.all(Array.from({ length: 200 }, () =>
                    resolveAccountStorageContext(credentials, { encryption: null, usage: 'identity' })));
                expect(cold).toHaveLength(200);
                expect(cold.every(context => context.mode === 'plain' && context.encryption === null)).toBe(true);
                expect(currentnessCount() - beforeColdReads).toBe(1);
                const beforeStorageEffect = currentnessCount();
                await expect(resolveAccountStorageContext(credentials, { encryption: null, usage: 'fresh-authority' }))
                    .resolves.toEqual({ mode: 'plain', encryption: null });
                expect(currentnessCount() - beforeStorageEffect).toBe(1);
                const afterStorageReads = currentnessCount();
                const requestedRef = { ...ref, contractDigest: rowReadContract.contractDigest };
                await expect(createActivePluginCollectionClientForContractRef({ ref: requestedRef, fresh: false }))
                    .resolves.toMatchObject({ status: 'ready' });
                let tagReads = 0;
                let dataReads = 0;
                for (let index = 0; index < 20; index++) {
                    const beforeTag = currentnessCount();
                    await expect(client.identityTag({ field: 'id', components: [`row-${index}`] }))
                        .resolves.toMatchObject({ status: 'ready' });
                    tagReads += currentnessCount() - beforeTag;
                    expect.soft(currentnessCount() - beforeTag).toBe(1);
                    const beforeData = currentnessCount();
                    await expect(client.get('same')).resolves.toEqual({ status: 'ready',
                        row: { rowId: 'same', revision: 1, value: { id: 'same' } }, absenceEpoch: 2 });
                    await expect(client.query({ indexId: 'by-id', order: 'asc' })).resolves.toMatchObject({ status: 'ready',
                        rows: [{ value: { id: 'same' } }], changeCursor: 9 });
                    dataReads += currentnessCount() - beforeData;
                    expect.soft(currentnessCount() - beforeData).toBe(0);
                }
                const ordinaryReads = currentnessCount() - afterStorageReads;
                console.info('ACCOUNT-CURRENTNESS-F1 cost', { mode: 'plain', identityTags: 20, dataOperations: 40, tagReads, dataReads });
                expect(ordinaryReads).toBe(20);
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(20);
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/query')).toHaveLength(20);
                const beforeWriterResolution = currentnessCount();
                await expect(createActivePluginCollectionClientForContractRef({ ref: requestedRef }))
                    .resolves.toMatchObject({ status: 'ready' });
                expect(currentnessCount() - beforeWriterResolution).toBe(0);
                const beforeWrite = currentnessCount();
                await expect(client.mutate([{ kind: 'put', value: { id: 'same' }, expectedRevision: 1 }]))
                    .resolves.toMatchObject({ status: 'updated' });
                expect(currentnessCount() - beforeWrite).toBe(1);
                const beforeAbsentWrite = currentnessCount();
                await expect(client.mutate([{ kind: 'put', value: { id: 'new' }, expectedRevision: 'absent' }]))
                    .resolves.toMatchObject({ status: 'updated' });
                expect(currentnessCount() - beforeAbsentWrite).toBe(1);
                currentness = { ...createPlainAccountEncryptionCurrentnessFixture({ version: 2, updatedAt: 2 }), mode: 'e2ee',
                    signingKeyFingerprint: 'changed-signing', contentKeyFingerprint: 'changed-content',
                    recipientEnvelopeReadiness: { status: 'available' } };
                expect(binding.peek()?.mode).toBe('plain');
                // A write asks the Home how it is stored now, so a stale Plain row never leaves.
                const beforeRefusedWrite = currentnessCount();
                await expect(client.mutate([{ kind: 'put', value: { id: 'same' }, expectedRevision: 2 }]))
                    .resolves.toEqual({ status: 'unavailable', reason: 'account-encryption-material-unavailable' });
                expect(currentnessCount() - beforeRefusedWrite).toBe(1);
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/mutate')).toHaveLength(2);
                expect(binding.peek()?.mode).toBe('plain');
                const beforeRefusedTag = currentnessCount();
                await expect(client.identityTag({ field: 'id', components: ['same'] }))
                    .resolves.toEqual({ status: 'unavailable', reason: 'account-encryption-material-unavailable' });
                expect(currentnessCount() - beforeRefusedTag).toBe(1);
                // A read still trusts the connection's answer; the Home's refusal makes the next one ask again.
                await expect(client.get('same')).resolves.toEqual({ status: 'rejected', code: 'collection_content_mode_mismatch' });
                expect(binding.peek()).toBeNull();
                const beforeRefusedRead = currentnessCount();
                await expect(client.get('same')).resolves.toEqual({ status: 'unavailable', reason: 'account-encryption-material-unavailable' });
                expect(currentnessCount() - beforeRefusedRead).toBe(1);
                expect(binding.peek()?.mode).toBe('e2ee');
                retireActiveServerAccountScopeLifetime();
                const beforeRetired = home.httpRequests.length;
                await expect(client.get('same')).resolves.toEqual({ status: 'unavailable', reason: 'account-scope-changed' });
                await expect(client.query({ indexId: 'by-id', order: 'asc' }))
                    .resolves.toEqual({ status: 'unavailable', reason: 'account-scope-changed' });
                expect(home.httpRequests).toHaveLength(beforeRetired);
                expect(dataReads).toBe(0);
            }, () => currentness);
        } finally { installDisconnectedServerSocketBoundary(); }
    });

    it.each(['plain', 'e2ee'] as const)('one Load more identity burst makes %s currentness GETs once at most', async mode => {
        const secret = new Uint8Array(32).fill(47);
        const material = { type: 'legacy' as const, secret };
        const currentness: AccountEncryptionCurrentnessResponse = mode === 'plain'
            ? createPlainAccountEncryptionCurrentnessFixture()
            : { mode, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing-key-1', contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint),
                recipientEnvelopeReadiness: { status: 'available' } };
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        try {
            await withRowReadClient(() => undefined, async (client, home) => {
                const network = await import('@/utils/system/runtimeFetch');
                let gate = createDeferred<void>();
                // Hold the external HTTP response so all ten row identities overlap.
                const removeOverlay = network.pushRuntimeFetchOverlay(next => async (input, init) => {
                    const response = await next(input, init);
                    if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') await gate.promise;
                    return response;
                });
                const count = () => home.httpRequests.filter(request => request.path === '/v1/account/encryption/currentness').length;
                try {
                    for (let burst = 0; burst < 2; burst++) {
                        const before = count();
                        const cancelled = new AbortController();
                        const reads = Promise.all(Array.from({ length: 10 }, (_, index) => client.identityTag(
                            { field: 'id', components: [`row-${burst}-${index}`] },
                            index === 0 ? { signal: cancelled.signal } : undefined)));
                        if (mode === 'plain') {
                            await vi.waitFor(() => expect(count()).toBeGreaterThan(before));
                            await vi.dynamicImportSettled();
                            if (burst === 1) cancelled.abort();
                        }
                        gate.resolve();
                        const results = await reads;
                        expect(results).toHaveLength(10);
                        results.forEach((result, index) => expect(result).toMatchObject(
                            mode === 'plain' && burst === 1 && index === 0
                                ? { status: 'unavailable', reason: 'operation-cancelled' } : { status: 'ready' }));
                        expect(count() - before).toBe(mode === 'plain' ? 1 : 0);
                        // The next press starts a new read: no settled identity is retained.
                        gate = createDeferred<void>();
                    }
                } finally { gate.resolve(); removeOverlay(); }
            }, () => currentness, mode === 'e2ee'
                ? { accountMode: mode, credentials: { token: createServedHomeAccountToken('alice'), secret: Buffer.from(secret).toString('base64url') } }
                : undefined);
        } finally { installDisconnectedServerSocketBoundary(); }
    });

    it('keys an identity tag after Plain to E2EE commits before its socket push arrives', async () => {
        const secret = new Uint8Array(32).fill(41);
        const material = { type: 'legacy' as const, secret };
        const encrypted: AccountEncryptionCurrentnessResponse = { mode: 'e2ee', version: 2, updatedAt: 2,
            signingKeyFingerprint: 'signing-key-2', contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint),
            recipientEnvelopeReadiness: { status: 'available' } };
        let currentness: AccountEncryptionCurrentnessResponse = createPlainAccountEncryptionCurrentnessFixture();
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        try {
            await withRowReadClient(() => undefined, async (client, home) => {
                const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
                if (!credentials) throw new Error('Expected restored Home credentials');
                const binding = apiSocket.getAccountEncryptionObservationBinding(credentials);
                if (!binding) throw new Error('Expected admitted socket observation');
                await binding.read();
                expect(binding.peek()?.mode).toBe('plain');
                const request = { field: 'id', components: ['provider-private-key'] };
                const plainTag = derivePluginCollectionIdentityTagV1({ pluginId, collectionId: rowReadContract.collectionId,
                    accountEncryptionMode: 'plain', material: null, ...request });
                const keyedTag = derivePluginCollectionIdentityTagV1({ pluginId, collectionId: rowReadContract.collectionId,
                    accountEncryptionMode: 'e2ee', material, ...request });
                expect(keyedTag).not.toBe(plainTag);
                currentness = encrypted;
                const before = home.httpRequests.filter(request => request.path === '/v1/account/encryption/currentness').length;
                await expect(client.identityTag(request)).resolves.toEqual({ status: 'ready', tag: keyedTag });
                expect(home.httpRequests.filter(request => request.path === '/v1/account/encryption/currentness').length - before).toBe(1);
                expect(binding.peek()?.mode).toBe('plain');
            }, () => currentness, { accountMode: 'plain',
                credentials: { token: createServedHomeAccountToken('alice'), secret: Buffer.from(secret).toString('base64url'), custody: 'historical' } });
        } finally { installDisconnectedServerSocketBoundary(); }
    });

    it.each([
        { mode: 'plain', identityFields: false },
        { mode: 'e2ee', identityFields: true },
        { mode: 'e2ee', identityFields: false },
    ] as const)('keeps admitted $mode tags (identity fields: $identityFields) and Data reads free of currentness GETs', async ({ mode, identityFields }) => {
        const secret = new Uint8Array(32).fill(43);
        const material = { type: 'legacy' as const, secret };
        const currentness: AccountEncryptionCurrentnessResponse = mode === 'plain'
            ? createPlainAccountEncryptionCurrentnessFixture()
            : { mode, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing-key-1', contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint),
                recipientEnvelopeReadiness: { status: 'available' } };
        const noIdentityContract = normalizePluginAccountCollectionContractV1({ pluginId,
            contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(rowReadDefinition.id,
                defineAccountCollection({ ...rowReadDefinition, identityFields: [] }))) });
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        try {
            await withRowReadClient(request => {
                if (request.path === '/v1/plugins/data/get') return Response.json({ row: null, absenceEpoch: 0 });
                if (request.path === '/v1/plugins/data/query') return Response.json({ rows: [], changeCursor: 1 });
                return undefined;
            }, async (client, home) => {
                const currentnessCount = () => home.httpRequests.filter(request => request.path === '/v1/account/encryption/currentness').length;
                const before = currentnessCount();
                for (let index = 0; index < 20; index++) {
                    await expect(client.identityTag({ field: 'id', components: [`row-${index}`] })).resolves.toMatchObject(identityFields
                        ? { status: 'ready' } : { status: 'rejected', code: 'plugin_collection_invalid_value' });
                    await expect(client.get(`row-${index}`)).resolves.toMatchObject({ status: 'ready', row: null });
                    await expect(client.query({ indexId: 'by-id', order: 'asc' })).resolves.toMatchObject({ status: 'ready', rows: [] });
                    expect(currentnessCount() - before).toBe(0);
                }
                console.info('ACCOUNT-CURRENTNESS-F1 cost', { mode, identityFields, identityTags: 20,
                    dataOperations: 40, currentnessGETs: currentnessCount() - before });
            }, () => currentness, { contract: identityFields ? rowReadContract : noIdentityContract,
                ...(mode === 'e2ee' ? { credentials: { token: createServedHomeAccountToken('alice'), secret: Buffer.from(secret).toString('base64url') } } : {}) });
        } finally { installDisconnectedServerSocketBoundary(); }
    });

    it('makes one HTTP query for repeated update refusals until the Account Availability cursor advances', async () => {
        let writerAcceptsReader = false;
        const publish = (scope: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>['scope'], availabilityCursor: number) =>
            replacePluginAccountAvailabilityProjection({
                scope, snapshot: { availabilityCursor, intentReads: [], materializations: [], snapshots: [] },
            });
        try {
            await withRowReadClient(request => {
                if (request.path !== '/v1/plugins/data/query') return undefined;
                return writerAcceptsReader
                    ? Response.json({ rows: [], changeCursor: 12 })
                    : Response.json({ error: 'collection_update_required' }, { status: 409 });
            }, async (_client, home) => {
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime) throw new Error('Home must establish its real Account lifetime');
                const query = (prefix: string) => createActivePluginCollectionClient({ contract: rowReadContract, accountLifetime: lifetime })
                    .query({ indexId: 'by-id', prefix: [prefix], order: 'asc' });
                const queries = () => home.requests.filter(request => request.path === '/v1/plugins/data/query');

                publish(lifetime.scope, 10);
                for (let i = 0; i < 15; i += 1) {
                    if (i === 7) publish(lifetime.scope, 10);
                    await expect(query(`link-${i}`)).resolves.toEqual({ status: 'rejected', code: 'collection_update_required' });
                }
                expect(queries()).toHaveLength(1);

                const changedDefinition = defineAccountCollection({
                    ...rowReadDefinition,
                    schema: defineProtocolObject({ id: defineProtocolString(), note: defineProtocolString() }, { policy: 'closed' }),
                });
                const changed = normalizePluginAccountCollectionContractV1({
                    pluginId, contribution: PluginAccountCollectionContributionV1Schema.parse(
                        projectPluginAccountCollectionDeclaration(changedDefinition.id, changedDefinition)),
                });
                const changedReader = createActivePluginCollectionClient({ contract: changed, accountLifetime: lifetime });
                await expect(changedReader.query({ indexId: 'by-id', order: 'asc' }))
                    .resolves.toEqual({ status: 'rejected', code: 'collection_update_required' });
                expect(queries()).toHaveLength(2);

                writerAcceptsReader = true;
                publish(lifetime.scope, 11);
                await expect(query('link-0')).resolves.toEqual({ status: 'ready', rows: [], changeCursor: 12 });
                expect(queries()).toHaveLength(3);
            });
        } finally { clearPluginAccountAvailabilityProjection(); }
    });

    it('keeps a late refusal from suppressing a fresh read after the Availability cursor advances', async () => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let queries = 0;
        try {
            await withRowReadClient(async request => {
                if (request.path !== '/v1/plugins/data/query') return undefined;
                queries += 1;
                if (queries !== 1) return Response.json({ rows: [], changeCursor: 12 });
                entered.resolve();
                await release.promise;
                return Response.json({ error: 'collection_update_required' }, { status: 409 });
            }, async (client) => {
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime) throw new Error('Home must establish its real Account lifetime');
                const publish = (availabilityCursor: number) => replacePluginAccountAvailabilityProjection({
                    scope: lifetime.scope, snapshot: { availabilityCursor, intentReads: [], materializations: [], snapshots: [] },
                });
                const query = () => client.query({ indexId: 'by-id', order: 'asc' });
                publish(10);
                const pending = query();
                try {
                    await entered.promise;
                    publish(11);
                    const fresh = query();
                    await vi.waitFor(() => expect(queries).toBe(2));
                    await expect(fresh).resolves.toEqual({ status: 'ready', rows: [], changeCursor: 12 });
                    release.resolve();
                    await expect(pending).resolves.toEqual({ status: 'rejected', code: 'collection_update_required' });
                    await expect(query()).resolves.toEqual({ status: 'ready', rows: [], changeCursor: 12 });
                    expect(queries).toBe(3);
                } finally {
                    release.resolve();
                    await pending;
                }
            });
        } finally { clearPluginAccountAvailabilityProjection(); }
    });

    it('coalesces identical get and query payloads while retaining distinct demands and no settled values', async () => {
        const release = createDeferred<void>();
        try {
            await withRowReadClient(async request => {
                if (request.path !== '/v1/plugins/data/get' && request.path !== '/v1/plugins/data/query') return undefined;
                await release.promise;
                return Response.json(request.path.endsWith('/get') ? { row: null, absenceEpoch: 2 } : { rows: [], changeCursor: 9 });
            }, async (client, home) => {
                const pending = Promise.all([client.get('same'), client.get('same'), client.get('other'),
                    client.query({ indexId: 'by-id', order: 'asc' }), client.query({ indexId: 'by-id', order: 'asc' }),
                    client.query({ indexId: 'by-id', order: 'asc', limit: 2 })]);
                await Promise.race([
                    pending.then(results => expect(results).toEqual(results.map(() => expect.objectContaining({ status: 'ready' })))),
                    vi.waitFor(() => expect(home.requests.filter(request => request.path === '/v1/plugins/data/get'
                        || request.path === '/v1/plugins/data/query').length).toBeGreaterThanOrEqual(4)),
                ]);
                release.resolve();
                expect((await pending).every(result => result.status === 'ready')).toBe(true);
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(2);
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/query')).toHaveLength(2);
                await expect(client.get('same')).resolves.toMatchObject({ status: 'ready', row: null });
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(3);
            });
        } finally { release.resolve(); }
    });

    it('detaches an initiating borrower without aborting an independently admitted reader', async () => {
        const release = createDeferred<void>();
        const entered = createDeferred<void>();
        try {
            await withRowReadClient(async request => {
                if (request.path !== '/v1/plugins/data/get') return undefined;
                entered.resolve();
                await release.promise;
                return Response.json({ row: null, absenceEpoch: 2 });
            }, async (_client, home) => {
                const controller = new AbortController();
                const firstAdmission = await prepareCollectionOperation({ signal: controller.signal });
                const secondAdmission = await prepareCollectionOperation(undefined);
                if (firstAdmission.status !== 'ready' || secondAdmission.status !== 'ready') throw new Error('Both callers must admit independently');
                const body = PluginCollectionGetRequestV1Schema.parse({ pluginId, collectionId: ref.collectionId,
                    readerContext: { ...ref, contractDigest: rowReadContract.contractDigest }, rowId: 'same' });
                const first = requestCollectionOperation({ operation: firstAdmission.operation, kind: 'read',
                    path: '/v1/plugins/data/get', body });
                const survivor = requestCollectionOperation({ operation: secondAdmission.operation, kind: 'read',
                    path: '/v1/plugins/data/get', body });
                try {
                    await entered.promise;
                    controller.abort();
                    expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')[0]?.signal?.aborted).toBe(false);
                    release.resolve();
                    await expect(first).resolves.toMatchObject({ status: 'unavailable', reason: 'operation-cancelled' });
                    await expect(survivor).resolves.toMatchObject({ status: 'response', body: { row: null, absenceEpoch: 2 } });
                    expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(1);
                } finally {
                    release.resolve();
                    await Promise.allSettled([first, survivor]);
                    await firstAdmission.operation.release();
                    await secondAdmission.operation.release();
                }
            });
        } finally { release.resolve(); }
    });

    it('settles an Account-retired reader before its held HTTP response without an explicit caller signal', async () => {
        const release = createDeferred<void>();
        const entered = createDeferred<void>();
        try {
            await withRowReadClient(async request => {
                if (request.path !== '/v1/plugins/data/get') return undefined;
                entered.resolve();
                await release.promise;
                return Response.json({ row: null, absenceEpoch: 2 });
            }, async (client, home) => {
                const pending = client.get('same');
                try {
                    await entered.promise;
                    retireActiveServerAccountScopeLifetime();
                    await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'account-scope-changed' });
                    expect(home.requests.find(request => request.path === '/v1/plugins/data/get')?.signal?.aborted).toBe(true);
                } finally { release.resolve(); await pending; }
            });
        } finally { release.resolve(); }
    });

    it('keeps a mutation absence witness fresh while an ordinary row observation is pending', async () => {
        const release = createDeferred<void>();
        let reads = 0;
        try {
            await withRowReadClient(async request => {
                if (request.path === '/v1/plugins/data/get') {
                    const absenceEpoch = ++reads;
                    if (absenceEpoch === 1) await release.promise;
                    return Response.json({ row: null, absenceEpoch });
                }
                if (request.path === '/v1/plugins/data/mutate') {
                    const input = PluginCollectionMutationRequestV1Schema.parse(request.body);
                    expect(input.operations[0]).toMatchObject({ kind: 'put', expectedAbsenceEpoch: 2 });
                    return Response.json({ status: 'updated', changeCursor: 9, results: [{ rowId: 'same', revision: 1, deleted: false }] });
                }
                return undefined;
            }, async (client, home) => {
                const ordinary = client.get('same');
                await vi.waitFor(() => expect(reads).toBe(1));
                const mutation = client.mutate([{ kind: 'put', value: { id: 'same' }, expectedRevision: 'absent' }]);
                await vi.waitFor(() => expect(reads).toBe(2));
                release.resolve();
                await expect(ordinary).resolves.toMatchObject({ status: 'ready', absenceEpoch: 1 });
                await expect(mutation).resolves.toMatchObject({ status: 'updated' });
                expect(home.requests.filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(2);
            });
        } finally { release.resolve(); }
    });

    it('does not coalesce identical physical mutations', async () => {
        const release = createDeferred<void>();
        try {
            await withRowReadClient(async request => {
                if (request.path !== '/v1/plugins/data/mutate') return undefined;
                await release.promise;
                return Response.json({ status: 'updated', changeCursor: 9, results: [{ rowId: 'same', revision: 2, deleted: false }] });
            }, async (client, home) => {
                const mutation = [{ kind: 'put' as const, value: { id: 'same' }, expectedRevision: 1 }];
                const pending = Promise.all([client.mutate(mutation), client.mutate(mutation)]);
                await vi.waitFor(() => expect(home.requests.filter(request => request.path === '/v1/plugins/data/mutate')).toHaveLength(2));
                release.resolve();
                expect((await pending).every(result => result.status === 'updated')).toBe(true);
            });
        } finally { release.resolve(); }
    });

    it.each(['updated', 'unknown'] as const)('separates post-mutation reads from pre-write observations after an %s receipt', async receipt => {
        const release = createDeferred<void>();
        let reads = 0;
        let deleted = false;
        try {
            await withRowReadClient(async request => {
                if (request.path === '/v1/plugins/data/get') {
                    const snapshot = deleted ? { row: null, absenceEpoch: 2 } : {
                        row: PluginCollectionRowV1Schema.parse({ rowId: 'same', revision: 1,
                            content: { t: 'plain', v: {} }, projection: { id: 'same' } }), absenceEpoch: 1,
                    };
                    if (++reads === 1) await release.promise;
                    return Response.json(snapshot);
                }
                if (request.path === '/v1/plugins/data/mutate') {
                    const input = PluginCollectionMutationRequestV1Schema.parse(request.body);
                    expect(input.operations).toEqual([{ kind: 'delete', rowId: 'same', expectedRevision: 1 }]);
                    deleted = true;
                    // A malformed acknowledgement cannot undo an applied write.
                    return Response.json(receipt === 'unknown' ? {} : { status: 'updated', changeCursor: 9,
                        results: [{ rowId: 'same', revision: 2, deleted: true }] });
                }
                return undefined;
            }, async client => {
                const ordinary = client.get('same');
                await vi.waitFor(() => expect(reads).toBe(1));
                const outcome = await client.mutate([{ kind: 'delete', rowId: 'same', expectedRevision: 1 }]);
                expect(outcome).toMatchObject(receipt === 'unknown'
                    ? { status: 'unavailable', reason: 'mutation-outcome-unknown' } : { status: 'updated' });
                const current = client.get('same');
                await vi.waitFor(() => expect(reads).toBe(2));
                release.resolve();
                await expect(current).resolves.toMatchObject({ status: 'ready', row: null, absenceEpoch: 2 });
                await expect(ordinary).resolves.toMatchObject({ status: 'ready', row: { revision: 1 }, absenceEpoch: 1 });
            });
        } finally { release.resolve(); }
    });
});

describe('mounted Collection contract acquisition through real Home authority', () => {
    it('bootstraps an authored bundled query only through the Account claim and canonical Availability refresh', async () => {
        let allowClaim = false;
        let claimed: Extract<ReturnType<typeof PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse>, { manifest: unknown }> | null = null;
        const refs = () => claimed ? normalizePluginAccountCollectionContractsV1({ pluginId: claimed.manifest.id,
            contributions: claimed.manifest.contributes.accountCollections }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
            ({ pluginId, collectionId, schemaVersion, contractDigest })) : [];
        const intent = () => ({ pluginId: claimed!.manifest.id, desiredVersion: null, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: refs(), revision: 'one' });
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://bundled-collection-bootstrap.test', accountId: 'alice' }],
            route: request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']) {
                    if (!allowClaim) return Response.json({ error: 'claim_refused' }, { status: 403 });
                    const claim = PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(request.body);
                    // The App names the declaration first; a Home that does not hold it asks for the whole one.
                    if (!('manifest' in claim)) return Response.json({ error: 'plugin_declaration_not_found' }, { status: 404 });
                    claimed = claim;
                    return Response.json({ intent: intent() });
                }
                if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                    return Response.json({ availabilityCursor: 4, snapshots: [], inventoryComplete: true, releases: [] });
                }
                if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                    return Response.json({ availabilityCursor: 4, pluginIds: claimed ? [claimed.manifest.id] : [], failedPluginIds: [],
                        intentReads: claimed ? [{ pluginId: claimed.manifest.id, response: { availabilityCursor: 4,
                            hostingCapability: { enabled: false }, intent: intent(), release: null, uiArtifacts: [], packageAssets: [] } }] : [] });
                }
                if (request.path === '/v1/plugins/data/contract' && claimed) {
                    const requested = PluginCollectionContractReadRequestV1Schema.parse(request.body);
                    const contracts = normalizePluginAccountCollectionContractsV1({ pluginId: claimed.manifest.id,
                        contributions: claimed.manifest.contributes.accountCollections });
                    const contract = contracts.find(candidate => candidate.collectionId === requested.ref.collectionId
                        && candidate.contractDigest === requested.ref.contractDigest);
                    return contract ? Response.json({ access: 'writable', contract }) : Response.json({ error: 'collection_unavailable' }, { status: 404 });
                }
                if (request.path === '/v1/plugins/data/query') return Response.json({ rows: [], changeCursor: 9 });
                return undefined;
            },
        });
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Home must establish its real Account lifetime');
            await sync.refreshPluginAccountAvailability();
            const bundledPluginId = 'example.cold-links';
            const readAvailability = () => readPluginAccountAvailability(lifetime.scope);
            const selected = readAvailability().readCurrentAccountExecution(bundledPluginId);
            if (selected.kind !== 'available') throw new Error('The app asset boundary must declare the authored plugin');
            const declaration = selected.manifest.contributes.accountCollections?.find(candidate => candidate.indexes.length > 0
                && (candidate.migrations?.length ?? 0) === 0);
            if (!declaration) throw new Error('The authored bundle must declare an indexed Account Collection');
            const storage = createPluginUiAccountStorageScope({ pluginId: bundledPluginId, accountLifetime: lifetime, readAvailability });
            const uiData = createPluginUiDataClient({ pluginId: bundledPluginId, accountLifetime: lifetime, readAvailability });
            expect(home.requests.some(request => request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'])).toBe(false);
            const { migrations: _migrations, ...definition } = declaration;
            const collection = storage.collection(defineAccountCollection(definition));
            await expect(uiData.openCollectionQuery({ collectionId: declaration.id, uiQueryId: 'all', parameters: {} }))
                .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            expect(home.requests.filter(request => request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']))
                .toHaveLength(1);
            await expect(collection.query({ index: declaration.indexes[0]!.id, order: 'asc' }))
                .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            expect(home.requests.some(request => request.path.startsWith('/v1/plugins/data/'))).toBe(false);
            allowClaim = true;
            await expect(collection.query({ index: declaration.indexes[0]!.id, order: 'asc' }))
                .resolves.toMatchObject({ rows: [], changeCursor: 9 });
            expect(readAvailability().readCurrentCollectionContract({ pluginId: bundledPluginId, collectionId: declaration.id }))
                .toMatchObject({ kind: 'available' });
            expect(home.requests.filter(request => request.path === '/v1/plugins/data/query')).toHaveLength(1);
            const pager = await uiData.openCollectionQuery({ collectionId: declaration.id, uiQueryId: 'all', parameters: {} });
            pager.dispose();
        } finally { await home.dispose(); }
    });
    it('keeps 32 mounted Collection surfaces idle for 180 seconds and reads only the changed row among 16 Collections', async () => {
        const definitions = Array.from({ length: 16 }, (_, index) => defineAccountCollection({ ...definition, id: `links-${index}` }));
        const contracts = definitions.map(definition => normalizePluginAccountCollectionContractV1({ pluginId,
            contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(definition.id, definition)),
        }));
        const refs = contracts.map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
            ({ pluginId, collectionId, schemaVersion, contractDigest }));
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://collection-idle.test', accountId: 'alice' }],
            route: request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path === '/v1/plugins/data/contract') {
                    const requested = PluginCollectionContractReadRequestV1Schema.parse(request.body);
                    const contract = contracts.find(contract => contract.collectionId === requested.ref.collectionId);
                    if (!contract) throw new Error('Unexpected Collection');
                    return Response.json({ access: 'writable', contract });
                }
                if (request.path === '/v1/plugins/data/get') return Response.json({ row: null, absenceEpoch: 0 });
                return undefined;
            },
        });
        const surfaces: Array<Readonly<{ unmount(): Promise<void> }>> = [];
        const reads: Promise<unknown>[] = [];
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the real Account lifetime');
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'enabled', writableCollections: refs, revision: 'one' },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: manifest, collectionContracts: refs, uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            for (const definition of definitions) {
                for (const rowId of ['link', 'other']) {
                    const collection = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability }).collection(definition);
                    await expect(collection.get(rowId)).resolves.toBeNull();
                    surfaces.push(await renderHook(() => {
                        React.useEffect(() => {
                            const watch = collection.watch({ kind: 'row', rowId }, () => {
                                const read = collection.get(rowId);
                                void read.catch(() => undefined);
                                reads.push(read);
                            });
                            return () => watch.dispose();
                        }, []);
                    }));
                }
            }
            const before = home.requests.length;
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            await vi.advanceTimersByTimeAsync(180_000);
            expect(home.requests.slice(before).filter(request => request.path.startsWith('/v1/plugins/data/'))).toEqual([]);
            const contract = contracts[0]!;
            const notice = (cursor: number, rowIds: string[]) => ({ cursor, kind: 'pluginDomain',
                entityId: `pluginDomain/${pluginId}/data-collection/${contract.collectionId}`, changedAt: cursor,
                hint: { pluginDomain: 'dataCollection', pluginId, collectionId: contract.collectionId,
                    contractDigest: contract.contractDigest, revision: cursor, rowIds },
            });
            publishActivePluginCollectionChanges(Array.from({ length: 1_000 }, (_, index) => notice(index + 1, [`unrelated-${index}`])));
            expect(reads).toEqual([]);
            publishActivePluginCollectionChanges([notice(1_001, ['link'])]);
            await expect(Promise.all(reads)).resolves.toEqual([null]);
            const requests = home.requests.slice(before).filter(request => request.path === '/v1/plugins/data/get' || request.path === '/v1/plugins/data/query');
            expect(requests).toHaveLength(1);
            expect(requests[0]?.body).toMatchObject({ pluginId, collectionId: contract.collectionId, rowId: 'link' });
            // A precise successor replaces an unseen publication in the
            // coalesced feed. Both row watches must catch up, even though the
            // successor names neither row. An observed predecessor is quiet.
            const precise = (cursor: number, previousCursor: number) => ({ ...notice(cursor, ['unrelated']),
                hint: { ...notice(cursor, ['unrelated']).hint, indexChanges: { previousCursor, keys: [] } } });
            publishActivePluginCollectionChanges([precise(1_003, 1_002)]);
            await expect(Promise.all(reads)).resolves.toEqual([null, null, null]);
            publishActivePluginCollectionChanges([precise(1_004, 1_003)]);
            expect(reads).toHaveLength(3);
        } finally {
            vi.useRealTimers();
            for (const surface of surfaces) await surface.unmount();
            await Promise.allSettled(reads);
            await home.dispose();
        }
    });
    it('serves the public Account storage scope without a Machine and retires its real cursor watch', async () => {
        let enabled = true;
        let currentRef = ref;
        let disableAfterContract = false;
        let disableOnCurrentness = false;
        let disableOnRead = false;
        let cancelKvRead: AbortController | null = null;
        let holdKvRead = false;
        let heldKvResponse: ((response: Response) => void) | undefined;
        let heldKvSignal: AbortSignal | null | undefined;
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-storage-scope.test', accountId: 'alice',
            encryptionCurrentness: () => {
                if (disableOnCurrentness) { enabled = false; disableOnCurrentness = false; }
                return createPlainAccountEncryptionCurrentnessFixture({ version: 0, updatedAt: 0 });
            },
        }],
            route: request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path === '/v1/plugins/data/contract') {
                    if (disableAfterContract) disableOnCurrentness = true;
                    return Response.json({ access: 'writable', contract });
                }
                if (request.path === '/v1/plugins/data/get') {
                    if (disableOnRead) enabled = false;
                    return Response.json({ row: null, absenceEpoch: 0 });
                }
                if (request.path === `/v1/account/plugin-storage/${pluginId}`) {
                    if (request.method === 'GET') {
                        cancelKvRead?.abort();
                        if (holdKvRead) {
                            heldKvSignal = request.signal;
                            return new Promise<Response>(resolve => { heldKvResponse = resolve; });
                        }
                        return Response.json({ status: 'absent' });
                    }
                    return Response.json({ status: 'updated', revision: 1 });
                }
                if (request.path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 37, changesFloor: 0 }));
                return undefined;
            },
        });
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Home must establish its real Account lifetime');
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled, offlineUiHosting: 'enabled', writableCollections: [currentRef], revision: 'one' },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: manifest, collectionContracts: [currentRef], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const storage = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability });
            const { createHostedWebAccountDataBridge } = await import('./hostedWebAccountDataBridge');
            const bridge = createHostedWebAccountDataBridge({
                dataClient: createPluginUiDataClient({ pluginId, accountLifetime: lifetime, readAvailability }),
                publish: () => undefined,
            });
            const collection = storage.collection(definition);
            await expect(collection.get('link')).resolves.toBeNull();
            const kvGetCount = () => home.requests.filter(request =>
                request.method === 'GET' && request.path === `/v1/account/plugin-storage/${pluginId}`).length;
            const beforeKvBurst = kvGetCount();
            const readers = Array.from({ length: 12 }, () => storage.kv.get('missing'));
            expect(await Promise.all(readers)).toEqual(readers.map(() => null));
            expect(kvGetCount() - beforeKvBurst).toBe(1);

            const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
            const notifyKvChange = (owner: string, cursor: number) => {
                const hint = { pluginDomain: 'dataKv' as const, pluginId: owner, keys: ['other'] };
                publishActivePluginCollectionChanges([{ kind: 'pluginDomain', hint, cursor, changedAt: 1,
                    entityId: buildPluginDomainAccountChangeEntityId(hint) }]);
            };
            notifyKvChange('example.unrelated', 38);
            await expect(storage.kv.get('other')).resolves.toBeNull();
            await expect(storage.kv.list()).resolves.toEqual({ items: [] });
            expect(kvGetCount() - beforeKvBurst).toBe(1);

            notifyKvChange(pluginId, 39);
            holdKvRead = true;
            const first = new AbortController();
            const second = new AbortController();
            const pending = Promise.allSettled([
                storage.kv.get('missing', { signal: first.signal }),
                storage.kv.get('missing', { signal: second.signal }),
            ]);
            try {
                await vi.waitFor(() => expect(heldKvResponse).toBeDefined());
                const stalledResponse = heldKvResponse;
                const beforeRetry = kvGetCount();
                first.abort();
                expect(heldKvSignal?.aborted).toBe(false);
                holdKvRead = false;
                await expect(bridge.handle({ kind: 'data', operation: 'accountKv.get', arguments: ['missing'], fresh: true }))
                    .resolves.toEqual({ kind: 'data', value: null });
                expect(kvGetCount() - beforeRetry).toBe(1);
                second.abort();
                expect(await pending).toMatchObject([
                    { status: 'rejected', reason: { code: 'plugin_collection_cancelled' } },
                    { status: 'rejected', reason: { code: 'plugin_collection_cancelled' } },
                ]);
                expect(heldKvSignal?.aborted).toBe(true);
                stalledResponse?.(Response.json({ status: 'absent' }));
            } finally {
                bridge.dispose();
                first.abort();
                second.abort();
                heldKvResponse?.(Response.json({ status: 'absent' }));
                await pending;
            }
            const beforeWrite = kvGetCount();
            await expect(storage.kv.set('selected', 'link', { expectedVersion: 'absent' })).resolves.toEqual({ version: 0 });
            expect(kvGetCount()).toBe(beforeWrite);
            await expect(storage.kv.get('selected')).resolves.toBeNull();
            expect(kvGetCount()).toBe(beforeWrite + 1);
            disableOnRead = true;
            await expect(collection.get('link')).rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            enabled = true;
            disableOnRead = false;
            disableAfterContract = true;
            await expect(collection.put({ id: 'link' }, { expectedRevision: 1 }))
                .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            expect(home.requests.some(request => request.path === '/v1/plugins/data/mutate')).toBe(false);
            enabled = true;
            disableAfterContract = false;
            disableOnCurrentness = false;
            const declaration: PluginAccountCollectionDefinition = definition;
            expect(() => storage.collection(declaration).watch({ index: 'undeclared', order: 'asc' }, () => undefined))
                .toThrowError(expect.objectContaining({ code: 'plugin_collection_invalid_value' }));
            const changes: Array<Readonly<{ kind: string; changeCursor: number }>> = [];
            const watch = collection.watch({ kind: 'collection' }, change => changes.push(change));
            const publish = (cursor: number) => publishActivePluginCollectionChanges([{
                cursor, kind: 'pluginDomain', entityId: `pluginDomain/${pluginId}/data-collection/links`, changedAt: 1,
                hint: { pluginDomain: 'dataCollection', pluginId, collectionId: 'links', contractDigest: ref.contractDigest, revision: 3, full: true },
            }]);
            publish(31);
            expect(changes).toEqual([{ kind: 'changed', changeCursor: 31 }]);
            resetActivePluginCollectionChanges();
            await vi.waitFor(() => expect(changes).toContainEqual({ kind: 'reset', changeCursor: 37 }));
            const rowChanges: Array<Readonly<{ kind: string; changeCursor: number }>> = [];
            const otherRowChanges: typeof rowChanges = [];
            const rowReads: Array<ReturnType<typeof collection.get>> = [];
            const rowWatch = collection.watch({ kind: 'row', rowId: 'link' }, change => {
                rowChanges.push(change);
                const read = collection.get('link');
                // A failed assertion can retire the Account before this read settles.
                void read.catch(() => undefined);
                rowReads.push(read);
            });
            const otherRowWatch = collection.watch({ kind: 'row', rowId: 'other' }, change => otherRowChanges.push(change));
            const rowNotice = (cursor: number, rowIds: string[]) => ({
                cursor, kind: 'pluginDomain', entityId: `pluginDomain/${pluginId}/data-collection/links`, changedAt: 1,
                hint: { pluginDomain: 'dataCollection', pluginId, collectionId: 'links', contractDigest: ref.contractDigest, revision: 3, rowIds },
            });
            const beforeUnrelated = home.requests.length;
            publishActivePluginCollectionChanges(Array.from({ length: 1_000 }, (_, index) => rowNotice(100 + index, [`unrelated-${index}`])));
            expect(rowChanges).toEqual([]);
            expect(otherRowChanges).toEqual([]);
            expect(rowReads).toHaveLength(0);
            expect(home.requests).toHaveLength(beforeUnrelated);
            expect(changes.at(-1)).toEqual({ kind: 'changed', changeCursor: 1_099 });
            publishActivePluginCollectionChanges([rowNotice(1_100, ['unrelated', 'link']), rowNotice(1_101, ['other'])]);
            expect(rowChanges).toEqual([{ kind: 'changed', changeCursor: 1_100 }]);
            expect(otherRowChanges).toEqual([{ kind: 'changed', changeCursor: 1_101 }]);
            expect(changes.at(-1)).toEqual({ kind: 'changed', changeCursor: 1_101 });
            await expect(Promise.all(rowReads.splice(0))).resolves.toEqual([null]);
            expect(home.requests.slice(beforeUnrelated).filter(request => request.path === '/v1/plugins/data/get')).toHaveLength(1);
            expect(home.requests.slice(beforeUnrelated).some(request => request.path === '/v1/plugins/data/query')).toBe(false);
            publish(1_102);
            expect(rowChanges).toContainEqual({ kind: 'changed', changeCursor: 1_102 });
            expect(otherRowChanges).toContainEqual({ kind: 'changed', changeCursor: 1_102 });
            await Promise.all(rowReads.splice(0));
            resetActivePluginCollectionChanges();
            await vi.waitFor(() => {
                expect(rowChanges).toContainEqual({ kind: 'reset', changeCursor: 37 });
                expect(otherRowChanges).toContainEqual({ kind: 'reset', changeCursor: 37 });
            });
            await Promise.all(rowReads.splice(0));
            rowWatch.dispose();
            otherRowWatch.dispose();
            expect(() => collection.watch({ kind: 'row', rowId: '' }, () => undefined))
                .toThrowError(expect.objectContaining({ code: 'plugin_collection_invalid_value' }));
            const beforeRetirement = changes.length;
            enabled = false;
            const storageRequests = () => home.requests.filter(request => request.path.startsWith('/v1/plugins/data/')
                || request.path.startsWith('/v1/account/plugin-storage/'));
            const beforeRefused = storageRequests().length;
            publish(38);
            await expect(collection.get('link')).rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            await expect(storage.kv.set('selected', 'other', { expectedVersion: 'absent' })).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
            expect(storageRequests()).toHaveLength(beforeRefused);
            expect(changes).toHaveLength(beforeRetirement);
            enabled = true;
            currentRef = { ...ref, collectionId: 'other' };
            expect(() => collection.watch({ kind: 'collection' }, () => undefined)).toThrowError(expect.objectContaining({ code: 'plugin_collection_undeclared' }));
            currentRef = ref;
            const cancelled = new AbortController(); cancelled.abort();
            await expect(collection.get('link', { signal: cancelled.signal })).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
            for (const reason of ['cancelled', 'settled'] as const) {
                const invocation = new AbortController();
                let current = true;
                const bound = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability,
                    signal: invocation.signal, isCurrent: () => current });
                const retained = bound.collection(definition);
                const invalidated = vi.fn();
                const subscription = retained.watch({ kind: 'row', rowId: 'link' }, invalidated);
                if (reason === 'cancelled') invocation.abort(); else current = false;
                const code = reason === 'cancelled' ? 'plugin_collection_cancelled' : 'plugin_account_storage_unavailable';
                const before = storageRequests().length;
                await expect(retained.get('late')).rejects.toMatchObject({ code });
                await expect(retained.put({ id: 'late' }, { expectedRevision: 'absent' })).rejects.toMatchObject({ code });
                await expect(bound.kv.get('late')).rejects.toMatchObject({ code });
                await expect(bound.kv.set('late', true, { expectedVersion: 'absent' })).rejects.toMatchObject({ code });
                expect(() => retained.watch({ kind: 'collection' }, invalidated)).toThrowError(expect.objectContaining({ code }));
                publish(39);
                expect(invalidated).not.toHaveBeenCalled();
                expect(storageRequests()).toHaveLength(before);
                subscription.dispose();
            }
            cancelKvRead = new AbortController();
            const bound = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability,
                signal: cancelKvRead.signal });
            const writesBefore = storageRequests().filter(request => request.method === 'POST').length;
            await expect(bound.kv.set('late', true, { expectedVersion: 'absent' }))
                .rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
            expect(storageRequests().filter(request => request.method === 'POST')).toHaveLength(writesBefore);
            cancelKvRead = null;
            const retainedWatch = collection.watch({ kind: 'row', rowId: 'link' }, change => changes.push(change));
            await home.switchAccount('home', 'bob');
            publish(39);
            await expect(collection.get('link')).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
            expect(changes).toHaveLength(beforeRetirement);
            watch.dispose();
            retainedWatch.dispose();
        } finally { await home.dispose(); }
    });
    it.each([
        ['get', 'put'], ['put', 'put'], ['get', 'delete'], ['get', 'forget'], ['get', 'batch'],
    ] as const)('keeps each mutation admission independent of a pending %s when calling %s', async (firstOperation, mutation) => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let contractReads = 0;
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://collection-writer-admission.test', accountId: 'alice' }],
            route: async request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path === '/v1/plugins/data/contract') {
                    contractReads++;
                    if (firstOperation === 'put' && contractReads === 1) {
                        entered.resolve();
                        await release.promise;
                        return Response.json({ access: 'readOnly', contract });
                    }
                    return Response.json({ access: 'writable', contract });
                }
                if (request.path === '/v1/plugins/data/get') {
                    if (firstOperation === 'get') {
                        entered.resolve();
                        await release.promise;
                    }
                    return Response.json({ row: null, absenceEpoch: 0 });
                }
                if (request.path === '/v1/plugins/data/mutate') {
                    const input = PluginCollectionMutationRequestV1Schema.parse(request.body);
                    return Response.json({ status: 'updated', changeCursor: 9,
                        results: input.operations.map(operation => ({ rowId: operation.rowId, revision: 2, deleted: operation.kind === 'delete' })) });
                }
                if (request.path === '/v1/plugins/data/forget') {
                    PluginCollectionForgetRequestV1Schema.parse(request.body);
                    return Response.json({ status: 'forgotten' });
                }
                return undefined;
            },
        });
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Home must establish its real Account lifetime');
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'enabled', writableCollections: [ref], revision: 'one' },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: manifest, collectionContracts: [ref], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const collection = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability }).collection(definition);
            const first = firstOperation === 'get' ? collection.get('earlier')
                : collection.put({ id: 'earlier' }, { expectedRevision: 1 });
            const firstOutcome = first.then(value => ({ value }), error => ({ error }));
            await entered.promise;
            const written = mutation === 'put' ? collection.put({ id: 'later' }, { expectedRevision: 1 })
                : mutation === 'delete' ? collection.delete('later', { expectedRevision: 1 })
                    : mutation === 'forget' ? collection.forget('later', { expectedRevision: 1 })
                        : collection.batch([{ kind: 'put', value: { id: 'later' }, expectedRevision: 1 }]);
            const outcome = await written.then(value => ({ status: 'written', value }), error => ({ status: 'refused', error,
                contractReads, paths: home.requests.map(request => request.path) }));
            expect(outcome).toEqual({ status: 'written', value: mutation === 'batch'
                ? { status: 'updated', changeCursor: 9, results: [{ rowId: 'later', revision: 2, deleted: false }] }
                : { rowId: 'later',
                ...(mutation === 'put' ? { revision: 2, value: { id: 'later' } }
                    : mutation === 'delete' ? { revision: 2, deleted: true } : { forgotten: true }) } });
            release.resolve();
            expect(await firstOutcome).toMatchObject(firstOperation === 'get' ? { value: null }
                : { error: { code: 'plugin_account_storage_unavailable' } });
            expect(contractReads).toBe(firstOperation === 'get' ? 1 : 2);
        } finally { release.resolve(); await home.dispose(); }
    });
    it('shares only the pending contract HTTP read across independently bound readers without retaining its access', async () => {
        let allowed = true;
        let gate = createDeferred<void>();
        const entered = createDeferred<void>();
        let hold = true;
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://collection-admission.test', accountId: 'alice' }],
            route: async request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path !== '/v1/plugins/data/contract') return undefined;
                entered.resolve();
                if (hold) await gate.promise;
                return allowed ? Response.json({ access: 'writable', contract })
                    : Response.json({ error: 'collection_unavailable' }, { status: 404 });
            },
        });
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Home must establish its real Account lifetime');
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                    availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'enabled', writableCollections: [ref], revision: 'one' },
                    release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                        normalizedManifest: manifest, collectionContracts: [ref], uiSlots: [],
                        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                } }],
            } });
            const collection = createPluginUiDataClient({ pluginId, accountLifetime: lifetime, readAvailability }).collection(definition);
            const otherCollection = createPluginUiDataClient({ pluginId, accountLifetime: lifetime, readAvailability }).collection(definition);
            const signal = new AbortController().signal;
            const otherSignal = new AbortController().signal;
            const tags = Array.from({ length: 56 }, (_, index) => (index % 2 === 0 ? collection : otherCollection)
                .identityTag({ field: 'id', components: [String(index)] }, { signal: index % 2 === 0 ? signal : otherSignal }));
            const allTags = Promise.all(tags);
            // The HTTP response gate represents one pending authenticated contract read.
            // Release it after all callers have been admitted, then assert the physical work and results.
            await Promise.race([entered.promise, allTags]);
            await vi.dynamicImportSettled();
            gate.resolve(); hold = false;
            const values = await allTags;
            expect(new Set(values).size).toBe(56);
            expect(home.requests.filter(request => request.path === '/v1/plugins/data/contract')).toHaveLength(1);
            expect(lifetime.isCurrent()).toBe(true);

            // Admission is still per invocation. Only raw acquisition is shared;
            // cancelling its initiator leaves an independently admitted reader usable.
            hold = true; gate = createDeferred<void>();
            const cancelled = new AbortController();
            const retained = new AbortController();
            const independent = Promise.allSettled([
                collection.identityTag({ field: 'id', components: ['cancelled'] }, { signal: cancelled.signal }),
                otherCollection.identityTag({ field: 'id', components: ['retained'] }, { signal: retained.signal }),
            ]);
            await vi.waitFor(() => expect(home.requests.filter(request => request.path === '/v1/plugins/data/contract')).toHaveLength(2));
            await vi.dynamicImportSettled();
            cancelled.abort(); gate.resolve(); hold = false;
            const results = await independent;
            expect(results[0]).toMatchObject({ status: 'rejected', reason: { code: 'plugin_collection_cancelled' } });
            expect(results[1]).toMatchObject({ status: 'fulfilled', value: expect.any(String) });
            expect(home.requests.filter(request => request.path === '/v1/plugins/data/contract')).toHaveLength(2);

            allowed = false;
            await expect(collection.identityTag({ field: 'id', components: ['later'] }, { signal }))
                .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
            expect(home.requests.filter(request => request.path === '/v1/plugins/data/contract')).toHaveLength(3);
        } finally { gate.resolve(); await home.dispose(); }
    });

    it('re-admits each operation without re-delivering a held contract and still reads a changed contract', async () => {
        const heldDefinition = defineAccountCollection({ id: 'held-links', schemaVersion: 1,
            schema: defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' }),
            rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [], relations: [] });
        const changedDefinition = defineAccountCollection({ ...heldDefinition, schemaVersion: 2,
            schema: defineProtocolObject({ id: defineProtocolString(), title: defineProtocolString() }, { policy: 'closed' }) });
        const [held, changed] = [heldDefinition, changedDefinition].map(entry => normalizePluginAccountCollectionContractV1({ pluginId,
            contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(entry.id, entry)) }));
        const refOf = (entry: typeof held) => ({ pluginId, collectionId: entry!.collectionId,
            schemaVersion: entry!.schemaVersion, contractDigest: entry!.contractDigest });
        const served = new Map([held!, changed!].map(entry => [entry.contractDigest, entry]));
        let allowed = true;
        let contractBodies = 0;
        // Mirrors the server contract route: exact-ref admission on every read,
        // and the contract body only when the caller does not hold that digest.
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://collection-held-contract.test', accountId: 'alice' }],
            route: request => {
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } } }));
                if (request.path !== '/v1/plugins/data/contract') return undefined;
                const requested = PluginCollectionContractReadRequestV1Schema.parse(request.body);
                const contract = served.get(requested.ref.contractDigest);
                if (!allowed || !contract) return Response.json({ error: 'collection_unavailable' }, { status: 404 });
                if (requested.omitContract === true) return Response.json({ access: 'writable' });
                contractBodies += 1;
                return Response.json({ access: 'writable', contract });
            },
        });
        try {
            recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' } });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Home must establish its real Account lifetime');
            const contractReads = () => home.requests.filter(request => request.path === '/v1/plugins/data/contract').length;
            for (let operation = 0; operation < 8; operation++) {
                const admitted = await createActivePluginCollectionClientForContractRef({ accountLifetime: lifetime, ref: refOf(held) });
                expect(admitted).toMatchObject({ status: 'ready', access: 'writable', contract: { contractDigest: held!.contractDigest } });
            }
            // Admission stays per operation; only the unchanged body is not re-delivered.
            expect({ contractReads: contractReads(), contractBodies }).toEqual({ contractReads: 8, contractBodies: 1 });

            const upgraded = await createActivePluginCollectionClientForContractRef({ accountLifetime: lifetime, ref: refOf(changed) });
            expect(upgraded).toMatchObject({ status: 'ready', contract: { contractDigest: changed!.contractDigest, schemaVersion: 2 } });
            expect(contractBodies).toBe(2);

            allowed = false;
            const refused = await createActivePluginCollectionClientForContractRef({ accountLifetime: lifetime, ref: refOf(held) });
            expect(refused.status).not.toBe('ready');
        } finally { await home.dispose(); }
    });
});


describe('Account KV change delivery through the mounted Data owner', () => {
    it('reports temporary Home currentness loss as retryable through public Account KV', async () => {
        let syncSocket: Socket | undefined;
        installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundaryWithoutInitialCurrentness(socket);
            const auth = socket.auth;
            if (typeof auth === 'object' && auth.clientPurpose === 'sync') syncSocket = socket;
        });
        try {
            const kvPath = `/v1/account/plugin-storage/${pluginId}`;
            await withRowReadClient(request => request.path === kvPath
                ? Response.json({ status: 'absent' }) : undefined, async (_collection, home) => {
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime) throw new Error('Expected the Home Account lifetime');
                const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
                let currentnessFailure: 'transport' | 'forbidden' | undefined;
                const removeOverlay = pushRuntimeFetchOverlay(next => async (input, init) => {
                    if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') {
                        if (currentnessFailure === 'transport') throw new TypeError('Network request failed');
                        if (currentnessFailure === 'forbidden') return new Response(null, { status: 403 });
                    }
                    return next(input, init);
                });
                try {
                    let enabled = true;
                    const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope, snapshot: {
                        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId, response: {
                            availabilityCursor: 1, packageAssets: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                            intent: { pluginId, desiredVersion: '1.0.0', enabled, offlineUiHosting: 'enabled', writableCollections: [], revision: 'one' },
                            release: { ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                                normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
                                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } }, uiArtifacts: [],
                        } }],
                    } });
                    const { kv } = createPluginUiAccountStorageScope({ pluginId, accountLifetime: lifetime, readAvailability });
                    const get = () => kv.get('selected', { fresh: true });
                    const readFailure = <T>(operation: Promise<T>) => operation.then(() => null, (error: unknown) => error);
                    const unavailable = { status: 'unavailable', reason: 'account-currentness-unavailable' };
                    const unavailableCode = { code: 'plugin_account_storage_unavailable' };

                    await expect(get()).resolves.toBeNull();
                    const socket = syncSocket;
                    expect(socket?.connected).toBe(true);
                    if (!socket) throw new Error('Expected the connected Sync transport');

                    socket.connected = false;
                    for (const listener of socket.listeners('disconnect')) listener('transport close');
                    currentnessFailure = 'transport';
                    const lost = await prepareCollectionOperation(undefined, lifetime);
                    expect(lost).toMatchObject(unavailable);
                    const lostKv = await readFailure(get());

                    socket.connect();
                    const reconnecting = await prepareCollectionOperation(undefined, lifetime);
                    expect(reconnecting).toMatchObject({ ...unavailable, currentnessReadRetryable: true });
                    const reconnectingKv = await readFailure(get());

                    currentnessFailure = undefined;
                    await expect(get()).resolves.toBeNull();
                    const { generation, serverId } = getActiveServerSnapshot();
                    await setActiveShareableServerUrl('https://shared-collection-row-reads.test');
                    const changed = getActiveServerSnapshot();
                    expect(changed.serverId).toBe(serverId);
                    expect(changed.generation).toBeGreaterThan(generation);
                    await expect(get()).resolves.toBeNull();

                    // A fresh authority check reaches the Home even while the socket has a settled identity.
                    currentnessFailure = 'forbidden';
                    await expect(prepareCollectionOperation(undefined, lifetime, undefined, 'fresh-authority'))
                        .resolves.toEqual(unavailable);
                    const refused = await readFailure(kv.set('selected', 'one', { expectedVersion: 'absent' }));
                    expect(refused).toMatchObject(unavailableCode);
                    expect(refused).not.toHaveProperty('retryable', true);
                    expect(home.requests.some(request => request.path === kvPath && request.method !== 'GET')).toBe(false);

                    currentnessFailure = undefined;
                    enabled = false;
                    const revoked = await readFailure(get());
                    expect(revoked).toMatchObject(unavailableCode);
                    expect(revoked).not.toHaveProperty('retryable', true);
                    enabled = true;

                    await home.switchAccount('home', 'bob');
                    await expect(prepareCollectionOperation(undefined, lifetime)).resolves.toEqual({
                        status: 'unavailable', reason: 'account-scope-changed',
                    });
                    const retired = await readFailure(get());
                    expect(retired).toMatchObject(unavailableCode);
                    expect(retired).not.toHaveProperty('retryable', true);

                    expect({ lostKv, reconnectingKv }).toMatchObject({
                        lostKv: { ...unavailableCode, retryable: true },
                        reconnectingKv: { ...unavailableCode, retryable: true },
                    });
                    expect(lost).toMatchObject({ currentnessReadRetryable: true });
                    for (const failure of [lostKv, reconnectingKv]) {
                        if (!isPluginError(failure)) throw new Error('Expected the typed storage failure');
                        const { details } = readPluginActionFailureAuthorPayload(failure.data);
                        expect(presentActionExecutionFailure({ ok: false, errorCode: failure.code, message: failure.message, details }).reason)
                            .toBe(t('settingsPlugins.targetSelection.unreachableThisHome'));
                    }
                } finally {
                    removeOverlay();
                }
            }, () => createPlainAccountEncryptionCurrentnessFixture());
        } finally {
            installDisconnectedServerSocketBoundary();
        }
    });

    it('delivers keyed external changes without reads, coalesces a batch, and releases native and hosted observers', async () => {
        await withRowReadClient(() => undefined, async () => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected restored Account lifetime');
            const readAvailability = () => createPluginAccountAvailabilityReader({ scope: lifetime.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [] } });
            const client = createPluginUiDataClient({ pluginId, accountLifetime: lifetime, readAvailability });
            const native = vi.fn();
            const watch = await client.watchAccountData({ kind: 'kv', key: 'saved-views' }, native);
            const { createHostedWebAccountDataBridge } = await import('./hostedWebAccountDataBridge');
            const changes: unknown[] = [];
            const bridge = createHostedWebAccountDataBridge({ dataClient: client, publish: change => changes.push(change) });
            const opened = await bridge.handle({ kind: 'data', operation: 'accountData.watch', arguments: [{ kind: 'kv', key: 'saved-views' }] });
            expect(opened).toMatchObject({ kind: 'data', value: expect.any(String) });
            const { buildPluginDomainAccountChangeEntityId, PluginDomainChangeEntrySchema } = await import('@happier-dev/protocol/changes');
            const change = (cursor: number, keys: string[], owner = pluginId) => PluginDomainChangeEntrySchema.parse({
                kind: 'pluginDomain', cursor, changedAt: 1,
                entityId: buildPluginDomainAccountChangeEntityId({ pluginId: owner, pluginDomain: 'dataKv', keys }),
                hint: { pluginDomain: 'dataKv', pluginId: owner, keys },
            });
            const boundary = vi.spyOn(globalThis, 'fetch');
            const before = boundary.mock.calls.length;
            publishActivePluginCollectionChanges([change(1, ['other']), change(2, ['saved-views'], 'example.other')]);
            expect(native).not.toHaveBeenCalled();
            expect(changes).toHaveLength(0);
            publishActivePluginCollectionChanges([change(3, ['saved-views']), change(4, ['saved-views'])]);
            expect(native).toHaveBeenCalledTimes(1);
            expect(changes).toHaveLength(1);
            expect(boundary.mock.calls.length).toBe(before);
            watch.dispose();
            bridge.dispose();
            publishActivePluginCollectionChanges([change(5, ['saved-views'])]);
            expect(native).toHaveBeenCalledTimes(1);
            expect(changes).toHaveLength(1);
            boundary.mockRestore();
        });
    });
});


it('delivers a real hinted Task KV publication using the existing normalized change plan without reads', async () => {
    await withRowReadClient(() => undefined, async () => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        const client = createPluginUiDataClient({ pluginId, accountLifetime: lifetime,
            readAvailability: () => createPluginAccountAvailabilityReader({ scope: lifetime.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [] } }) });
        const listener = vi.fn();
        const watch = await client.watchAccountData({ kind: 'internalTasks' }, listener);
        const boundary = vi.spyOn(globalThis, 'fetch');
        const before = boundary.mock.calls.length;
        const unrelated = [{ kind: 'kv' as const, entityId: 'self', cursor: 100, changedAt: 1,
            hint: { keys: Array.from({ length: 1000 }, (_, index) => `workspace:other-${index}`) } }];
        publishActivePluginCollectionChanges(unrelated, planSyncActionsFromChanges(unrelated).kv);
        expect(listener).not.toHaveBeenCalled();
        const task = [{ kind: 'kv' as const, entityId: 'self', cursor: 101, changedAt: 1, hint: { keys: ['todo.own-task', 'todo.index'] } }];
        publishActivePluginCollectionChanges(task, planSyncActionsFromChanges(task).kv);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(boundary.mock.calls.length).toBe(before);

        listener.mockClear();
        const { buildTaskResourceChangeEntityIdV1 } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const mixed = [
            { kind: 'kv' as const, entityId: 'self', cursor: 102, changedAt: 1, hint: { keys: ['todo.own-task', 'todo.index'] } },
            { kind: 'kv' as const, entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: 'other-owner', taskId: 'shared-task' }),
                cursor: 103, changedAt: 1 },
        ];
        const { acquireTriageListWindow, readTriageListWindowSnapshot, refreshTriageListWindow } =
            await import('../../../../../../../packages/plugins/triage/src/ui/window/mountedWindow');
        const { createTriageEphemeralSharedScopeFixture } =
            await import('../../../../../../../packages/plugins/triage/src/ui/window/ephemeralSharedScope.test-support');
        const { testkitLocator, testkitSnapshot, testkitViewer } =
            await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
        const { TriageListEntriesResultV1Schema } = await import('../../../../../../../packages/plugins/triage/src/actions/listEntriesProtocol');
        const { INTERNAL_TASK_SOURCE_V1 } = await import('../../../../../../../packages/plugins/triage/src/internalTasks/identity');
        const scope = createTriageEphemeralSharedScopeFixture();
        const source = INTERNAL_TASK_SOURCE_V1;
        const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
        const watching = createDeferred<void>();
        const host = { executeAction: vi.fn(async (action: string) => {
            if (action === 'entries/reobserve-v1') throw new Error('No exact read can recover both changes');
            return TriageListEntriesResultV1Schema.parse({
                v: 1, configuredSourcesStatus: 'complete',
                configuredSources: [{ sourceInstanceId, configurationRowId: sourceInstanceId, source, available: true }],
                window: { v: 1, coverage: 'complete', assembledAtMs: changed ? 2 : 1,
                    rows: ['own-task', 'shared-task'].map((entryId, index) => ({
                        entryRef: { source, kindId: 'task', collisionScope: index === 0 ? 'personal' : 'account:other-owner', entryId },
                        lane: '1-open', sortAtMs: 1, presence: { kind: 'present', observedAtMs: changed ? 2 : 1 },
                        selected: { kind: 'selected', sourceInstanceId, reason: 'onlyPresent' },
                        observation: { sourceInstanceId, observedAtMs: changed ? 2 : 1, outcome: { kind: 'present',
                            locator: testkitLocator(), snapshot: testkitSnapshot({ title: `${entryId} ${changed ? 'changed' : 'initial'}` }), viewer: testkitViewer() } },
                        otherObservations: [], observedByCount: 1,
                    })),
                    lanes: [{ sourceInstanceId, source, health: { kind: 'walkFinished' }, exhausted: true }],
                },
            });
        }) };
        let changed = false;
        const lease = acquireTriageListWindow(host, scope, undefined, { async watchAccountData(selection, next, options) {
            const subscription = await client.watchAccountData(selection, next, options);
            if (selection.kind === 'internalTasks') watching.resolve();
            return subscription;
        } });
        const titles = () => readTriageListWindowSnapshot(host, scope).window?.rows
            .map(row => row.content?.outcome.snapshot.title).sort();
        try {
            await watching.promise;
            await refreshTriageListWindow('view', host, scope);
            expect(titles()).toEqual(['own-task initial', 'shared-task initial']);
            host.executeAction.mockClear();
            changed = true;
            publishActivePluginCollectionChanges(mixed, planSyncActionsFromChanges(mixed).kv);
            expect(listener.mock.calls).toEqual([[undefined]]);
            await vi.waitFor(() => expect(titles()).toEqual(['own-task changed', 'shared-task changed']));
            expect(host.executeAction).toHaveBeenCalledTimes(1);
            expect(boundary.mock.calls.length).toBe(before);
        } finally {
            lease.release();
            watch.dispose();
            boundary.mockRestore();
        }
    });
});

it('keeps watching after the page that asked closes, and stops with the Account', async () => {
    await withRowReadClient(() => undefined, async () => {
        const account = captureActiveServerAccountScopeLifetime();
        if (!account) throw new Error('Expected Account lifetime');
        // A page opened with its Home in the address reads through its own binding, which ends when that page closes.
        let pageOpen = true;
        const closePage = new Set<() => void>();
        const page = { scope: account.scope, accountLifetime: account, isCurrent: () => pageOpen && account.isCurrent(),
            onRetire: (cancel: () => void) => { closePage.add(cancel); return { dispose: () => { closePage.delete(cancel); } }; } };
        const client = createPluginUiDataClient({ pluginId, accountLifetime: page,
            readAvailability: () => createPluginAccountAvailabilityReader({ scope: account.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [] } }) });
        const listener = vi.fn();
        await client.watchAccountData({ kind: 'internalTasks' }, listener);
        pageOpen = false;
        for (const cancel of [...closePage]) cancel();
        publishActivePluginCollectionChanges([{ kind: 'kv', entityId: 'todo.own-task', cursor: 100, changedAt: 1 }]);
        expect(listener).toHaveBeenCalledTimes(1);
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        retireActiveServerAccountScopeLifetime();
        publishActivePluginCollectionChanges([{ kind: 'kv', entityId: 'todo.own-task', cursor: 101, changedAt: 1 }], undefined, account.scope);
        expect(listener).toHaveBeenCalledTimes(1);
    });
});

it('observes external core Task changes through AccountChange without fetching', async () => {
    await withRowReadClient(() => undefined, async () => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        const client = createPluginUiDataClient({ pluginId, accountLifetime: lifetime,
            readAvailability: () => createPluginAccountAvailabilityReader({ scope: lifetime.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [] } }) });
        const listener = vi.fn();
        const watch = await client.watchAccountData({ kind: 'internalTasks' }, listener);
        const { buildTaskResourceChangeEntityIdV1 } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const boundary = vi.spyOn(globalThis, 'fetch');
        const before = boundary.mock.calls.length;
        publishActivePluginCollectionChanges([{ kind: 'kv', entityId: 'workspace:other', cursor: 100, changedAt: 1 }]);
        expect(listener).not.toHaveBeenCalled();
        publishActivePluginCollectionChanges([
            { kind: 'kv', entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: 'other-owner', taskId: 'shared-task' }), cursor: 101, changedAt: 1 },
            ...Array.from({ length: 1000 }, (_, index) => ({ kind: 'kv', entityId: `todo.own-task-${index}`, cursor: 102 + index, changedAt: 1 })),
        ]);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({ kind: 'internalTasks', accountId: lifetime.scope.accountId, tasks: [
            { ownerAccountId: 'other-owner', taskId: 'shared-task' },
            ...Array.from({ length: 1000 }, (_, index) => ({ ownerAccountId: lifetime.scope.accountId, taskId: `own-task-${index}` })),
        ] });
        expect(boundary.mock.calls.length).toBe(before);
        watch.dispose();
        publishActivePluginCollectionChanges([{ kind: 'kv', entityId: 'todo.own-task', cursor: 1102, changedAt: 1 }]);
        expect(listener).toHaveBeenCalledTimes(1);
        boundary.mockRestore();
    });
});

it.each([
    { kind: 'internalTasks' },
    { kind: 'kv', key: 'saved-views' },
] as const)('wakes the existing hosted $kind watch when its own Home connects with no data change', async selection => {
    await withRowReadClient(() => undefined, async () => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        const client = createPluginUiDataClient({ pluginId, accountLifetime: lifetime,
            readAvailability: () => createPluginAccountAvailabilityReader({ scope: lifetime.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [] } }) });
        const { createHostedWebAccountDataBridge } = await import('./hostedWebAccountDataBridge');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const publish = vi.fn();
        const bridge = createHostedWebAccountDataBridge({ dataClient: client, publish });
        try {
            const opened = await bridge.handle({ kind: 'data', operation: 'accountData.watch', arguments: [selection] });
            expect(opened).toMatchObject({ kind: 'data', value: expect.any(String) });
            const connected = { source: 'connected', changesCatchUp: true, firstConnect: true } as const;
            publishHomeAccountChange('another-home', undefined, connected);
            expect(publish).not.toHaveBeenCalled();
            publishHomeAccountChange(lifetime.scope.serverId, undefined, connected);
            expect(publish.mock.calls).toEqual([[{ kind: 'change', queryId: expect.any(String) }]]);
        } finally {
            bridge.dispose();
        }
        publishHomeAccountChange(lifetime.scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
        expect(publish).toHaveBeenCalledTimes(1);
    });
});
