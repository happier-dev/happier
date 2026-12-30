import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import {
    admitAccountWritePolicy,
    createAccountScopedCryptoMaterialSnapshotV1,
    type AccountScopedContentCryptoMaterial,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    computeAccountEncryptionMigrateKeyFingerprintV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import {
    normalizePluginAccountCollectionContractV1,
    openPluginCollectionPrivatePayloadV1,
    PluginCollectionMutationRequestV1Schema,
} from '@happier-dev/protocol/plugins/data/collectionsV1';

import { encodeBase64 } from '@/encryption/base64';
import type { NativeCryptoWorker, NativeCryptoWorkerDataKeyEnvelopeRequest } from '@/sync/encryption/nativeCryptoWorker/types';

const contribution = {
    id: 'channel-state',
    schemaVersion: 1,
    rowIdField: 'id',
    identityFields: [],
    schema: {
        type: 'object',
        properties: {
            id: { type: 'string', maxLength: 256 },
            status: { type: 'string', enum: ['enabled', 'disabled'] },
            title: { type: 'string', maxLength: 256 },
            privateNote: { type: 'string', maxLength: 256 },
        },
        required: ['id', 'status', 'title'],
        additionalProperties: false,
    },
    serverReadable: ['status', 'title'],
    indexes: [{
        id: 'by-status',
        fields: [
            { field: 'status', direction: 'asc' },
            { field: 'id', direction: 'asc' },
        ],
    }],
    uiQueries: [],
    relations: [],
    migrations: [],
} satisfies Parameters<typeof normalizePluginAccountCollectionContractV1>[0]['contribution'];
const contract = normalizePluginAccountCollectionContractV1({ pluginId: 'example.channels', contribution });

type RecordedEnvelopeBatch = Readonly<{
    serverId: string | null;
    accountId: string;
    itemCount: number;
    purpose: string | null;
    recipientSeedBase64: string | null;
}>;

function deterministicBytes(seed: number, length: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(new ArrayBuffer(length));
    for (let index = 0; index < length; index += 1) {
        out[index] = (seed * 31 + index * 17 + 13) & 0xff;
    }
    return out;
}

async function sealOtherCollectionEnvelope(params: Readonly<{
    recipientPublicKey: Uint8Array;
    dataKey: Uint8Array;
    seed: number;
}>): Promise<string> {
    const kem = await loadXWingDraft11();
    let offset = 0;
    const envelope = sealEncryptedDataKeyEnvelopeV1({
        suite: 'other',
        purpose: 'collection',
        dataKey: params.dataKey,
        recipientPublicKey: params.recipientPublicKey,
        kem,
        randomBytes: (length) => {
            offset += 1;
            return deterministicBytes(params.seed + offset, length);
        },
    });
    return encodeBase64(envelope, 'base64');
}

function sealSelfCollectionEnvelope(params: Readonly<{ contentRoot: Uint8Array; dataKey: Uint8Array; seed: number }>): string {
    return encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'collection',
        dataKey: params.dataKey, contentRoot: params.contentRoot, randomBytes: length => deterministicBytes(params.seed, length),
    }), 'base64');
}

function buildEncryptedCollectionRow(params: Readonly<{
    collection?: typeof contract;
    rowId: string;
    title: string;
    privateNote: string;
    material: AccountScopedContentCryptoMaterial;
    writePolicy: ReturnType<typeof admitAccountWritePolicy> | null;
    resourceDataKey: Uint8Array;
    encryptedDataKey: string;
    seed: number;
}>) {
    const value = {
        id: params.rowId,
        status: 'enabled' as const,
        title: params.title,
        privateNote: params.privateNote,
    };
    const encoded = encodePluginCollectionLogicalValueV1({
        writePolicy: params.writePolicy,
        contract: params.collection ?? contract,
        isValidLogicalValue: (candidate): candidate is typeof value =>
            typeof candidate === 'object' && candidate !== null && typeof (candidate as { id?: unknown }).id === 'string',
        value,
        encryptionMode: 'e2ee',
        material: params.material,
        resourceDataKey: params.resourceDataKey,
        ownerAccountId: 'account-a',
        randomBytes: (length) => deterministicBytes(params.seed, length),
    });
    if (encoded.status !== 'encoded') {
        throw new Error(`Expected encrypted fixture row ${params.rowId} to encode`);
    }
    return {
        rowId: params.rowId,
        value,
        resourceDataKey: params.resourceDataKey,
        encryptedDataKey: params.encryptedDataKey,
        wireRow: {
            rowId: params.rowId,
            revision: 1,
            content: encoded.content,
            projection: encoded.projection,
            encryptedDataKey: params.encryptedDataKey,
        },
    };
}

function buildStandardE2eeCurrentness(secret: Uint8Array): AccountEncryptionCurrentnessResponse {
    const material = { type: 'legacy' as const, secret };
    return {
        mode: 'e2ee',
        accountScopedWriteV2At: null,
        version: 8,
        signingKeyFingerprint: 'signing-key-8',
        contentKeyFingerprint:
            convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                createAccountScopedCryptoMaterialSnapshotV1({
                    accountEncryptionMode: 'e2ee',
                    material,
                }).contentPublicKeyFingerprint,
            ),
        updatedAt: 12,
        recipientEnvelopeReadiness: { status: 'available' },
    };
}

afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

async function loadComposedHarness(params: Readonly<{
    credentials: Readonly<{ token: string; secret: string }>;
    currentness: AccountEncryptionCurrentnessResponse;
    createEncryption: (deps: Readonly<{
        Encryption: typeof import('@/sync/encryption/encryption').Encryption;
        worker: NativeCryptoWorker;
    }>) => Promise<import('@/sync/encryption/encryption').Encryption>;
    responseForDataPath: (path: string, init: RequestInit) => Promise<Response> | Response;
}>) {
    vi.resetModules();
    const { resetDefaultNativeCryptoWorkerRoutingForTests } = await import(
        '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerRoutingConfig'
    );
    const { resetNativeCryptoWorkerCapabilityCacheForTests } = await import(
        '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerRouting'
    );
    const { resetNativeCryptoWorkerQueueLifecycleForTests } = await import(
        '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerQueue'
    );
    resetDefaultNativeCryptoWorkerRoutingForTests();
    resetNativeCryptoWorkerCapabilityCacheForTests();
    resetNativeCryptoWorkerQueueLifecycleForTests();

    const { createFakeCryptoWorker } = await import('@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker');
    const { Encryption } = await import('@/sync/encryption/encryption');

    const inner = createFakeCryptoWorker();
    const workerBatches: RecordedEnvelopeBatch[] = [];
    const worker: NativeCryptoWorker = {
        probe: () => inner.probe(),
        decryptDataKeyEnvelopeV1: async (request: NativeCryptoWorkerDataKeyEnvelopeRequest) => {
            workerBatches.push({
                serverId: request.scope.serverId,
                accountId: request.scope.accountId,
                itemCount: request.items.length,
                purpose: request.other?.purpose ?? null,
                recipientSeedBase64: request.other?.recipientSeedBase64 ?? null,
            });
            return await inner.decryptDataKeyEnvelopeV1(request);
        },
        decryptSecretboxJson: (request) => inner.decryptSecretboxJson(request),
        decryptAesGcmJson: (request) => inner.decryptAesGcmJson(request),
    };

    const encryption = await params.createEncryption({ Encryption, worker });
    encryption.configureNativeCryptoWorker({
        worker,
        routing: { mode: 'auto', minBatchSize: 1, minPayloadBytes: 0, maxBatchSize: 64 },
        scope: { accountId: 'account-a', serverId: 'server-a', generation: 1 },
    });

    const singularOpenSpy = vi.spyOn(encryption, 'decryptEncryptionKey');
    const batchOpenSpy = vi.spyOn(encryption, 'decryptEncryptionKeys');
    const resolveScopedAccountEncryption = vi.fn(async () => encryption);

    const lifetime = {
        scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };

    const transport = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(
        async (path, init = {}) => {
            if (path === '/v1/account/encryption/currentness') {
                return new Response(JSON.stringify(params.currentness), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return await params.responseForDataPath(path, init);
        },
    );

    vi.doMock('@/sync/domains/scope/activeServerAccountScope', () => ({
        captureActiveServerAccountScopeLifetime: () => lifetime,
    }));
    vi.doMock('@/sync/domains/server/serverRuntime', () => ({
        getActiveServerSnapshot: () => ({
            serverId: lifetime.scope.serverId,
            serverUrl: 'https://server.example',
            generation: 1,
        }),
        getActiveServerHomeCarrier: () => null,
    }));
    vi.doMock('@/sync/api/session/apiSocket', () => ({ apiSocket: { request: vi.fn() } }));
    vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
        captureServerRequestAuthorityForServerAccountScope: vi.fn(async () => ({
            scope: lifetime.scope,
            context: {
                token: params.credentials.token,
                targetServerUrl: 'https://server.example',
                credentials: params.credentials,
            },
            request: transport,
        })),
    }));
    vi.doMock('@/sync/encryption/scopedAccountEncryption', () => ({
        resolveScopedAccountEncryption,
    }));

    const client = await import('./activePluginCollectionClient');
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

    return {
        client,
        encryption,
        workerBatches,
        resolveScopedAccountEncryption,
        singularOpenSpy,
        batchOpenSpy,
        transport,
        dispose: () => {
            encryption.retireAccountMaterial();
        },
    };
}

describe('activePluginCollectionClient composed E2EE batch key-open, rotated credentials, and foreign/partial-failure controls', () => {
    it('treats an owned promoted row with a former public-recipient key copy as damaged', async () => {
        const accountSecret = deterministicBytes(7, 32);
        const accountRoot = deriveAccountContentRootV2(accountSecret);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(accountRoot));
        const resourceDataKey = deterministicBytes(20, 32);
        const encryptedDataKey = await sealOtherCollectionEnvelope({ recipientPublicKey: recipient.publicKey, dataKey: resourceDataKey, seed: 200 });
        const row = buildEncryptedCollectionRow({ rowId: 'private-channel', title: 'Private', privateNote: 'Private note',
            material: { type: 'legacy', secret: accountSecret }, writePolicy: null, resourceDataKey, encryptedDataKey, seed: 400 });
        const harness = await loadComposedHarness({
            credentials: { token: 'account-token', secret: Buffer.from(accountSecret).toString('base64url') },
            currentness: buildStandardE2eeCurrentness(accountSecret),
            createEncryption: ({ Encryption }) => Encryption.create(accountSecret),
            responseForDataPath: path => path === '/v1/plugins/data/get'
                ? Response.json({ row: row.wireRow, absenceEpoch: 0 }) : new Response(null, { status: 404 }),
        });
        try {
            const collection = harness.client.createActivePluginCollectionClient({ contract });
            expect(await collection.get('private-channel')).toMatchObject({ status: 'unavailable' });
        } finally { harness.dispose(); }
    });

    it('reads a hosted delivery alongside an Account-authored delivery in the owner’s query page', async () => {
        const collection = normalizePluginAccountCollectionContractV1({
            pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
            contribution: { ...contribution, id: CHANNEL_DELIVERIES_COLLECTION_ID },
        });
        const accountSecret = deterministicBytes(7, 32);
        const contentRoot = deriveAccountContentRootV2(accountSecret);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const hostedKey = deterministicBytes(20, 32);
        const ownKey = deterministicBytes(21, 32);
        const material = { type: 'legacy' as const, secret: accountSecret };
        const hosted = buildEncryptedCollectionRow({ collection, rowId: 'hosted', title: 'Hosted digest',
            privateNote: 'Rendered by the Home', material, writePolicy: null, resourceDataKey: hostedKey, seed: 400,
            encryptedDataKey: await sealOtherCollectionEnvelope({ recipientPublicKey: recipient.publicKey, dataKey: hostedKey, seed: 200 }),
        });
        const own = buildEncryptedCollectionRow({ collection, rowId: 'ordinary', title: 'Client delivery',
            privateNote: 'Rendered by the client', material, writePolicy: null, resourceDataKey: ownKey, seed: 401,
            encryptedDataKey: sealSelfCollectionEnvelope({ contentRoot, dataKey: ownKey, seed: 201 }),
        });
        const harness = await loadComposedHarness({
            credentials: { token: 'account-token', secret: Buffer.from(accountSecret).toString('base64url') },
            currentness: buildStandardE2eeCurrentness(accountSecret),
            createEncryption: ({ Encryption }) => Encryption.create(accountSecret),
            responseForDataPath: path => path === '/v1/plugins/data/query'
                ? Response.json({ rows: [hosted.wireRow, own.wireRow], changeCursor: 42 })
                : new Response(null, { status: 404 }),
        });
        try {
            const client = harness.client.createActivePluginCollectionClient({ contract: collection });
            await expect(client.query({ indexId: 'by-status', order: 'asc' })).resolves.toMatchObject({
                status: 'ready', rows: [{ value: hosted.value }, { value: own.value }],
            });
        } finally {
            harness.dispose();
        }
    });

    it('batches N SELF query-page resource key opens into 1 resolve + 1 worker dispatch (16 -> 1) with exact decoded parity', async () => {
        const accountSecret = deterministicBytes(7, 32);
        const credentials = {
            token: 'account-token',
            secret: Buffer.from(accountSecret).toString('base64url'),
        };
        const material = { type: 'legacy' as const, secret: accountSecret };
        const currentness = buildStandardE2eeCurrentness(accountSecret);
        const contentRoot = deriveAccountContentRootV2(accountSecret);

        const rowCount = 16;
        const fixtures = await Promise.all(Array.from({ length: rowCount }, async (_, index) => {
            const resourceDataKey = deterministicBytes(20 + index, 32);
            const encryptedDataKey = sealSelfCollectionEnvelope({
                contentRoot,
                dataKey: resourceDataKey,
                seed: 200 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `channel-${index}`,
                title: `Title ${index}`,
                privateNote: `secret-note-${index}`,
                material,
                writePolicy: null,
                resourceDataKey,
                encryptedDataKey,
                seed: 400 + index,
            });
        }));

        const harness = await loadComposedHarness({
            credentials,
            currentness,
            createEncryption: ({ Encryption }) => Encryption.create(accountSecret),
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/query') {
                    return Response.json({
                        rows: fixtures.map((entry) => entry.wireRow),
                        changeCursor: 42,
                    });
                }
                return new Response(null, { status: 404 });
            },
        });

        try {
            const collection = harness.client.createActivePluginCollectionClient({ contract });
            const result = await collection.query({ indexId: 'by-status', order: 'asc' });

            expect(result.status).toBe('ready');
            if (result.status !== 'ready') return;
            expect(result.rows).toHaveLength(rowCount);
            for (let index = 0; index < rowCount; index += 1) {
                expect(result.rows[index]?.value).toEqual(fixtures[index]!.value);
            }

            // Exact measured counts: 16 -> 1 resolve, 16 -> 0 singular opens, 0 -> 1 batched worker dispatch.
            expect(harness.resolveScopedAccountEncryption).toHaveBeenCalledTimes(1);
            expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(1);
            expect(harness.batchOpenSpy.mock.calls[0]?.[0]).toEqual(
                fixtures.map((entry) => entry.encryptedDataKey),
            );
            expect(harness.batchOpenSpy.mock.calls[0]?.[1]).toMatchObject({
                dataKeyPurpose: 'collection',
                workClass: 'interactive',
            });
            expect(harness.workerBatches).toHaveLength(1);
            expect(harness.workerBatches[0]).toMatchObject({
                serverId: 'server-a',
                accountId: 'account-a',
                itemCount: rowCount,
                purpose: null,
            });
        } finally {
            harness.dispose();
        }
    });

    it('fetches N mutation incumbents concurrently (8 -> 1 wave), opens SELF keys in 1 batch, and re-seals puts with incumbent keys', async () => {
        const accountSecret = deterministicBytes(13, 32);
        const credentials = {
            token: 'account-token',
            secret: Buffer.from(accountSecret).toString('base64url'),
        };
        const material = { type: 'legacy' as const, secret: accountSecret };
        const currentness = buildStandardE2eeCurrentness(accountSecret);
        const contentRoot = deriveAccountContentRootV2(accountSecret);

        const rowCount = 8;
        const fixtures = await Promise.all(Array.from({ length: rowCount }, async (_, index) => {
            const resourceDataKey = deterministicBytes(50 + index, 32);
            const encryptedDataKey = sealSelfCollectionEnvelope({
                contentRoot,
                dataKey: resourceDataKey,
                seed: 600 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `channel-${index}`,
                title: `Title ${index}`,
                privateNote: `secret-note-${index}`,
                material,
                writePolicy: null,
                resourceDataKey,
                encryptedDataKey,
                seed: 700 + index,
            });
        }));
        const fixtureByRowId = new Map(fixtures.map((entry) => [entry.rowId, entry]));

        let inFlightGets = 0;
        let maxConcurrentGets = 0;
        let capturedMutation: ReturnType<typeof PluginCollectionMutationRequestV1Schema.parse> | null = null;

        const harness = await loadComposedHarness({
            credentials,
            currentness,
            createEncryption: ({ Encryption }) => Encryption.create(accountSecret),
            responseForDataPath: async (path, init) => {
                if (path === '/v1/plugins/data/get') {
                    inFlightGets += 1;
                    maxConcurrentGets = Math.max(maxConcurrentGets, inFlightGets);
                    await new Promise<void>((resolve) => setTimeout(resolve, 15));
                    inFlightGets -= 1;
                    const body = JSON.parse(String(init.body ?? '{}')) as { rowId?: string };
                    const wireRow = body.rowId ? fixtureByRowId.get(body.rowId)?.wireRow ?? null : null;
                    return Response.json({ row: wireRow, absenceEpoch: 0 });
                }
                if (path === '/v1/plugins/data/mutate') {
                    capturedMutation = PluginCollectionMutationRequestV1Schema.parse(
                        JSON.parse(String(init.body ?? '{}')),
                    );
                    return Response.json({
                        status: 'updated',
                        results: capturedMutation.operations.map((op) => ({
                            rowId: op.rowId,
                            revision: 2,
                            deleted: false,
                        })),
                        changeCursor: 99,
                    });
                }
                return new Response(null, { status: 404 });
            },
        });

        try {
            const collection = harness.client.createActivePluginCollectionClient({ contract });
            const outcome = await collection.mutate(
                fixtures.map((entry) => ({
                    kind: 'put' as const,
                    expectedRevision: 1,
                    value: {
                        ...entry.value,
                        privateNote: `updated-${entry.rowId}`,
                    },
                })),
            );

            expect(outcome.status).toBe('updated');
            expect(maxConcurrentGets).toBe(rowCount);
            expect(harness.resolveScopedAccountEncryption).toHaveBeenCalledTimes(1);
            expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(1);
            expect(harness.workerBatches).toHaveLength(1);
            expect(harness.workerBatches[0]).toMatchObject({
                itemCount: rowCount,
                purpose: null,
            });

            // Verify every mutated ciphertext re-sealed with the exact incumbent resourceDataKey.
            expect(capturedMutation).not.toBeNull();
            expect(capturedMutation!.operations).toHaveLength(rowCount);
            for (const op of capturedMutation!.operations) {
                if (op.kind !== 'put' || op.content.t !== 'encrypted') {
                    throw new Error(`Expected encrypted put for ${op.rowId}`);
                }
                const incumbent = fixtureByRowId.get(op.rowId)!;
                expect(op.content.k).toBe('collection');
                expect(
                    openPluginCollectionPrivatePayloadV1({
                        ciphertext: op.content.c,
                        material: { type: 'dataKey', machineKey: incumbent.resourceDataKey },
                    }),
                ).toEqual({ privateNote: `updated-${op.rowId}` });
            }
        } finally {
            harness.dispose();
        }
    });

    it('opens rotated current-root and predecessor-root Collection rows in 1 batched call with zero stale key reuse', async () => {
        const currentRoot = deterministicBytes(51, 32);
        const predecessorRoot = deterministicBytes(52, 32);
        const legacyContentKey = deterministicBytes(53, 32);

        const currentRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(currentRoot));
        const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(currentRecipient.publicKey);
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 13 });
        const contentRootMaterial: AccountScopedContentCryptoMaterial = {
            type: 'contentRoot',
            contentRoot: currentRoot,
        };
        const currentness: AccountEncryptionCurrentnessResponse = {
            mode: 'e2ee',
            accountScopedWriteV2At: 13,
            version: 14,
            signingKeyFingerprint: 'signing-key-14',
            contentKeyFingerprint: rotatedContentKeyFingerprint,
            rotatedContentKeyFingerprint,
            updatedAt: 20,
            recipientEnvelopeReadiness: { status: 'available' },
        };
        const credentials = {
            token: 'rotated-account-token',
            secret: Buffer.from(deterministicBytes(54, 32)).toString('base64url'),
        };

        const currentRows = await Promise.all(Array.from({ length: 4 }, async (_, index) => {
            const resourceDataKey = deterministicBytes(80 + index, 32);
            const encryptedDataKey = sealSelfCollectionEnvelope({
                contentRoot: currentRoot,
                dataKey: resourceDataKey,
                seed: 800 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `cur-${index}`,
                title: `Current ${index}`,
                privateNote: `current-secret-${index}`,
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey,
                encryptedDataKey,
                seed: 850 + index,
            });
        }));

        const predecessorRows = await Promise.all(Array.from({ length: 4 }, async (_, index) => {
            const resourceDataKey = deterministicBytes(100 + index, 32);
            const encryptedDataKey = sealSelfCollectionEnvelope({
                contentRoot: predecessorRoot,
                dataKey: resourceDataKey,
                seed: 900 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `prev-${index}`,
                title: `Predecessor ${index}`,
                privateNote: `predecessor-secret-${index}`,
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey,
                encryptedDataKey,
                seed: 950 + index,
            });
        }));

        let activeFixtures = [...currentRows, ...predecessorRows];
        const readHistoryContent = vi.fn(async () => ({
            legacyContentKey: legacyContentKey.slice(),
            predecessorContentRoots: [predecessorRoot.slice()],
        }));

        const harness = await loadComposedHarness({
            credentials,
            currentness,
            createEncryption: async ({ Encryption }) =>
                Encryption.createForRotatedAccount({
                    readContentRoot: async () => currentRoot.slice(),
                    contentKeyFingerprint: rotatedContentKeyFingerprint,
                    readHistory: { readContent: readHistoryContent },
                }),
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/query') {
                    return Response.json({
                        rows: activeFixtures.map((entry) => entry.wireRow),
                        changeCursor: 55,
                    });
                }
                return new Response(null, { status: 404 });
            },
        });

        try {
            const collection = harness.client.createActivePluginCollectionClient({ contract });
            const first = await collection.query({ indexId: 'by-status', order: 'asc' });

            expect(first.status).toBe('ready');
            if (first.status !== 'ready') return;
            expect(first.rows).toHaveLength(activeFixtures.length);
            for (let index = 0; index < activeFixtures.length; index += 1) {
                expect(first.rows[index]?.value).toEqual(activeFixtures[index]!.value);
            }

            expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(1);
            expect(harness.batchOpenSpy.mock.calls[0]?.[0]).toHaveLength(8);
            expect(readHistoryContent).toHaveBeenCalledTimes(1);
            expect(harness.workerBatches.map(batch => batch.itemCount)).toEqual([8]);

            // Zero stale key reuse: rekey cur-0 to a fresh data key & envelope; unchanged rows stay cached
            // while cur-0 opens the fresh key in 1 single-item worker dispatch and decodes the rotated secret.
            const rotatedDataKey = deterministicBytes(199, 32);
            const rotatedEnvelope = sealSelfCollectionEnvelope({
                contentRoot: currentRoot,
                dataKey: rotatedDataKey,
                seed: 1200,
            });
            const rotatedRow = buildEncryptedCollectionRow({
                rowId: 'cur-0',
                title: 'Current 0',
                privateNote: 'rotated-fresh-secret-0',
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey: rotatedDataKey,
                encryptedDataKey: rotatedEnvelope,
                seed: 1250,
            });
            activeFixtures = [rotatedRow, ...activeFixtures.slice(1)];

            const second = await collection.query({ indexId: 'by-status', order: 'asc' });
            expect(second.status).toBe('ready');
            if (second.status !== 'ready') return;
            expect(second.rows[0]?.value).toEqual(rotatedRow.value);
            for (let index = 1; index < activeFixtures.length; index += 1) {
                expect(second.rows[index]?.value).toEqual(activeFixtures[index]!.value);
            }
            expect(harness.workerBatches).toHaveLength(2);
            expect(harness.workerBatches[1]?.itemCount).toBe(1);
            expect(readHistoryContent).toHaveBeenCalledTimes(1);
        } finally {
            harness.dispose();
        }
    });

    it('fails closed on foreign-account and corrupted envelopes with exact partial-failure counts without poisoning valid siblings or leaking keys', async () => {
        const currentRoot = deterministicBytes(61, 32);
        const predecessorRoot = deterministicBytes(62, 32);
        const foreignRoot = deterministicBytes(63, 32);
        const legacyContentKey = deterministicBytes(64, 32);

        const currentRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(currentRoot));
        const predecessorRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(predecessorRoot));
        const foreignRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(foreignRoot));
        const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(currentRecipient.publicKey);
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 13 });
        const contentRootMaterial: AccountScopedContentCryptoMaterial = {
            type: 'contentRoot',
            contentRoot: currentRoot,
        };
        const currentness: AccountEncryptionCurrentnessResponse = {
            mode: 'e2ee',
            accountScopedWriteV2At: 13,
            version: 15,
            signingKeyFingerprint: 'signing-key-15',
            contentKeyFingerprint: rotatedContentKeyFingerprint,
            rotatedContentKeyFingerprint,
            updatedAt: 21,
            recipientEnvelopeReadiness: { status: 'available' },
        };
        const credentials = {
            token: 'rotated-partial-token',
            secret: Buffer.from(deterministicBytes(65, 32)).toString('base64url'),
        };

        const currentValid = await Promise.all(Array.from({ length: 3 }, async (_, index) => {
            const resourceDataKey = deterministicBytes(140 + index, 32);
            const encryptedDataKey = await sealOtherCollectionEnvelope({
                recipientPublicKey: currentRecipient.publicKey,
                dataKey: resourceDataKey,
                seed: 1400 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `valid-cur-${index}`,
                title: `Valid Cur ${index}`,
                privateNote: `valid-cur-note-${index}`,
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey,
                encryptedDataKey,
                seed: 1450 + index,
            });
        }));

        const predecessorValid = await Promise.all(Array.from({ length: 2 }, async (_, index) => {
            const resourceDataKey = deterministicBytes(160 + index, 32);
            const encryptedDataKey = await sealOtherCollectionEnvelope({
                recipientPublicKey: predecessorRecipient.publicKey,
                dataKey: resourceDataKey,
                seed: 1500 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `valid-prev-${index}`,
                title: `Valid Prev ${index}`,
                privateNote: `valid-prev-note-${index}`,
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey,
                encryptedDataKey,
                seed: 1550 + index,
            });
        }));

        const foreignRows = await Promise.all(Array.from({ length: 2 }, async (_, index) => {
            const resourceDataKey = deterministicBytes(180 + index, 32);
            const encryptedDataKey = await sealOtherCollectionEnvelope({
                recipientPublicKey: foreignRecipient.publicKey,
                dataKey: resourceDataKey,
                seed: 1600 + index,
            });
            return buildEncryptedCollectionRow({
                rowId: `foreign-${index}`,
                title: `Foreign ${index}`,
                privateNote: `foreign-secret-${index}`,
                material: contentRootMaterial,
                writePolicy,
                resourceDataKey,
                encryptedDataKey,
                seed: 1650 + index,
            });
        }));

        const corruptedEnvelope = 'not-a-valid-key-envelope!!!';
        const readHistoryContent = vi.fn(async () => ({
            legacyContentKey: legacyContentKey.slice(),
            predecessorContentRoots: [predecessorRoot.slice()],
        }));

        const allWireByRowId = new Map(
            [...currentValid, ...predecessorValid, ...foreignRows].map((entry) => [entry.rowId, entry.wireRow]),
        );
        const currentOwnRows = currentValid.map((entry, index) => ({ ...entry.wireRow, encryptedDataKey: sealSelfCollectionEnvelope({
            contentRoot: currentRoot, dataKey: entry.resourceDataKey, seed: 2000 + index,
        }) }));
        let queryRows = [...currentOwnRows, foreignRows[0]!.wireRow];
        let failRowIdWith503: string | null = null;
        let inFlightGets = 0;
        let maxConcurrentGets = 0;
        let mutateHttpCalls = 0;

        const harness = await loadComposedHarness({
            credentials,
            currentness,
            createEncryption: async ({ Encryption }) =>
                Encryption.createForRotatedAccount({
                    readContentRoot: async () => currentRoot.slice(),
                    contentKeyFingerprint: rotatedContentKeyFingerprint,
                    readHistory: { readContent: readHistoryContent },
                }),
            responseForDataPath: async (path, init) => {
                if (path === '/v1/plugins/data/query') {
                    return Response.json({ rows: queryRows, changeCursor: 77 });
                }
                if (path === '/v1/plugins/data/get') {
                    inFlightGets += 1;
                    maxConcurrentGets = Math.max(maxConcurrentGets, inFlightGets);
                    await new Promise<void>((resolve) => setTimeout(resolve, 15));
                    inFlightGets -= 1;
                    const body = JSON.parse(String(init.body ?? '{}')) as { rowId?: string };
                    if (failRowIdWith503 && body.rowId === failRowIdWith503) {
                        return new Response(JSON.stringify({ error: 'internal_error' }), {
                            status: 503,
                            headers: { 'Content-Type': 'application/json' },
                        });
                    }
                    const wireRow = body.rowId ? allWireByRowId.get(body.rowId) ?? null : null;
                    return Response.json({ row: wireRow, absenceEpoch: 0 });
                }
                if (path === '/v1/plugins/data/mutate') {
                    mutateHttpCalls += 1;
                    return Response.json({ status: 'updated', results: [], changeCursor: 78 });
                }
                return new Response(null, { status: 404 });
            },
        });

        try {
            // 1. Direct openCollectionResourceKeys partial-failure isolation:
            //    3 current + 2 predecessor + 2 foreign + 1 corrupted -> 5 opened, 3 null, 0 sibling poisoning.
            const prepared = await harness.client.prepareCollectionOperation(undefined);
            expect(prepared.status).toBe('ready');
            if (prepared.status !== 'ready') return;
            const { operation } = prepared;
            try {
                const mixedEnvelopes = [
                    ...currentValid.map((entry) => entry.encryptedDataKey),
                    ...predecessorValid.map((entry) => entry.encryptedDataKey),
                    ...foreignRows.map((entry) => entry.encryptedDataKey),
                    corruptedEnvelope,
                ];
                const recipientOwnership = { collection: contract, owned: false };
                const opened = await harness.client.openCollectionResourceKeys(mixedEnvelopes, operation, recipientOwnership);

                expect(opened).toHaveLength(8);
                expect(opened.filter((key) => key !== null)).toHaveLength(5);
                expect(opened.filter((key) => key === null)).toHaveLength(3);
                for (let index = 0; index < currentValid.length; index += 1) {
                    expect(opened[index]).toEqual(currentValid[index]!.resourceDataKey);
                }
                for (let index = 0; index < predecessorValid.length; index += 1) {
                    expect(opened[currentValid.length + index]).toEqual(predecessorValid[index]!.resourceDataKey);
                }
                expect(opened[5]).toBeNull();
                expect(opened[6]).toBeNull();
                expect(opened[7]).toBeNull();

                // Corrupted envelope is rejected before dispatch; 7 valid-format envelopes run in 1 batch call
                // producing 2 worker dispatches: 7 on current root, 4 misses (2 predecessor + 2 foreign) on predecessor root.
                expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
                expect(harness.batchOpenSpy).toHaveBeenCalledTimes(1);
                expect(harness.batchOpenSpy.mock.calls[0]?.[0]).toHaveLength(7);
                expect(readHistoryContent).toHaveBeenCalledTimes(1);
                expect(harness.workerBatches.map((batch) => batch.itemCount)).toEqual([7, 4]);

                // Foreign envelopes must never be cached or leak keys on subsequent opens.
                const retryForeign = await harness.client.openCollectionResourceKeys(
                    foreignRows.map((entry) => entry.encryptedDataKey),
                    prepared.operation,
                    recipientOwnership,
                );
                expect(retryForeign).toEqual([null, null]);
            } finally {
                await prepared.operation.release();
            }

            // 2. Composed collection.query fails closed when any row carries a foreign-account envelope.
            harness.singularOpenSpy.mockClear();
            harness.batchOpenSpy.mockClear();
            const collection = harness.client.createActivePluginCollectionClient({ contract });
            queryRows = [...currentOwnRows, foreignRows[0]!.wireRow];
            const queryOutcome = await collection.query({ indexId: 'by-status', order: 'asc' });
            expect(queryOutcome).toEqual({ status: 'unavailable', reason: 'account-content-mismatch' });
            expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(1);
            expect(harness.batchOpenSpy.mock.calls[0]?.[0]).toHaveLength(3);

            // 3. Composed collection.mutate with 3 valid + 1 foreign incumbent fails closed with 0 mutations sent.
            harness.singularOpenSpy.mockClear();
            harness.batchOpenSpy.mockClear();
            inFlightGets = 0;
            maxConcurrentGets = 0;
            mutateHttpCalls = 0;
            const foreignMutationOutcome = await collection.mutate([
                ...currentValid.map((entry) => ({
                    kind: 'put' as const,
                    expectedRevision: 1,
                    value: { ...entry.value, privateNote: `mutated-${entry.rowId}` },
                })),
                {
                    kind: 'put' as const,
                    expectedRevision: 1,
                    value: { ...foreignRows[0]!.value, privateNote: 'must-not-write' },
                },
            ]);
            expect(foreignMutationOutcome).toEqual({ status: 'unavailable', reason: 'account-content-mismatch' });
            expect(maxConcurrentGets).toBe(4);
            expect(harness.singularOpenSpy).toHaveBeenCalledTimes(0);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(0);
            expect(mutateHttpCalls).toBe(0);

            // 4. Composed collection.mutate with 1 incumbent HTTP 503 fails closed before key-open and sends 0 mutations.
            harness.singularOpenSpy.mockClear();
            harness.batchOpenSpy.mockClear();
            inFlightGets = 0;
            maxConcurrentGets = 0;
            failRowIdWith503 = currentValid[1]!.rowId;
            const partialHttpOutcome = await collection.mutate(
                currentValid.map((entry) => ({
                    kind: 'put' as const,
                    expectedRevision: 1,
                    value: { ...entry.value, privateNote: `mutated-${entry.rowId}` },
                })),
            );
            expect(partialHttpOutcome).toEqual({ status: 'unavailable', reason: 'transport-unavailable' });
            expect(maxConcurrentGets).toBe(3);
            expect(harness.batchOpenSpy).toHaveBeenCalledTimes(0);
            expect(mutateHttpCalls).toBe(0);
        } finally {
            harness.dispose();
        }
    });

    it('refuses a whole query while this App has to be linked again for one of its rows, and still opens the others by id', async () => {
        const accountSecret = deterministicBytes(23, 32);
        const material = { type: 'legacy' as const, secret: accountSecret };
        const xWingRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
        const { Encryption: AccountEncryption } = await import('@/sync/encryption/encryption');
        const account = await AccountEncryption.create(accountSecret);
        const collection = normalizePluginAccountCollectionContractV1({ pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
            contribution: { ...contribution, id: CHANNEL_DELIVERIES_COLLECTION_ID } });
        const row = (rowId: string, seed: number, encryptedDataKey: string) => buildEncryptedCollectionRow({ collection, rowId, title: rowId, privateNote: `note-${rowId}`,
            material, writePolicy: null, resourceDataKey: deterministicBytes(seed, 32), encryptedDataKey, seed: seed + 100 });
        const open = row('open', 81, encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'collection', suite: 'legacy',
            dataKey: deterministicBytes(81, 32), recipientPublicKey: account.contentDataKey, randomBytes: length => deterministicBytes(500, length) }), 'base64'));
        const locked = row('locked', 82, await sealOtherCollectionEnvelope({ recipientPublicKey: xWingRecipient.publicKey, dataKey: deterministicBytes(82, 32), seed: 501 }));
        const harness = await loadComposedHarness({
            credentials: { token: 'account-token', secret: Buffer.from(accountSecret).toString('base64url') },
            currentness: buildStandardE2eeCurrentness(accountSecret),
            createEncryption: async () => (await import('@/auth/encryption/createEncryptionFromAuthCredentials')).createEncryptionFromAuthCredentials({
                token: 'account-token', encryption: { publicKey: encodeBase64(account.contentDataKey), machineKey: encodeBase64(account.getContentPrivateKey()) } }),
            responseForDataPath: (path, init) => path === '/v1/plugins/data/query' ? Response.json({ rows: [open.wireRow, locked.wireRow], changeCursor: 42 })
                : path === '/v1/plugins/data/get' ? Response.json({ row: (JSON.parse(String(init.body)).rowId === 'open' ? open : locked).wireRow, absenceEpoch: 0 })
                : new Response(null, { status: 404 }),
        });
        try {
            const client = harness.client.createActivePluginCollectionClient({ contract: collection });
            // Leaving the row out would read as deleted, so there is no shorter answer.
            expect(await client.query({ indexId: 'by-status', order: 'asc' })).toMatchObject({ status: 'unavailable', reason: 'account-content-mismatch' });
            expect(await client.get('open')).toMatchObject({ status: 'ready', row: { value: open.value } });
            expect((await client.get('locked')).status).toBe('unavailable');
        } finally { harness.dispose(); }
    });
});
