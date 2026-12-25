import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1} from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import {
    FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    compilePluginJsonSchema} from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import {
    encodePluginCollectionLogicalValueV1} from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import {
    isValidPluginJsonSchemaValue} from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { admitAccountWritePolicy,
    createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import {
    computeAccountEncryptionMigrateKeyFingerprintV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    measurePluginCollectionMutationRequestEncodedBytesV1,
    normalizePluginAccountCollectionContractV1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1,
    PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
    PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
    PluginCollectionMutationRequestV1Schema,
    sealPluginCollectionPrivatePayloadV1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { PLUGIN_COLLECTION_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';

const contract = normalizePluginAccountCollectionContractV1({
    pluginId: 'example.channels',
    contribution: {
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
                pendingMachineReconciliation: { type: 'boolean' },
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
    },
});

const quotaContract = normalizePluginAccountCollectionContractV1({
    pluginId: 'example.channels',
    contribution: {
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
                pendingMachineReconciliation: { type: 'boolean' },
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
        quota: { maxRows: 250, maxRowEncodedBytes: 32 * 1024 },
    },
});

const plainCurrentness = createPlainAccountEncryptionCurrentnessFixture({
    version: 7,
    updatedAt: 11,
});

const e2eeSecret = new Uint8Array(32).fill(7);
const e2eeCredentials = {
    token: 'account-token',
    secret: Buffer.from(e2eeSecret).toString('base64url'),
};
const e2eeMaterial = { type: 'legacy' as const, secret: e2eeSecret };
const e2eeCurrentness = {
    mode: 'e2ee' as const,
    accountScopedWriteV2At: null as number | null,
    version: 8,
    signingKeyFingerprint: 'signing-key-8',
    contentKeyFingerprint:
        convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: 'e2ee',
                material: e2eeMaterial,
            }).contentPublicKeyFingerprint,
        ),
    updatedAt: 12,
    recipientEnvelopeReadiness: { status: 'available' as const },
};

type ClientHarnessOptions = Readonly<{
    currentness?: AccountEncryptionCurrentnessResponse;
    credentials?: typeof e2eeCredentials & { recoveryLocator?: string; legacyContentKey?: string };
    homeIdentityId?: string;
    responseForDataPath?: (path: string, init: RequestInit) => Response;
    retireDuringDataRequest?: boolean | string;
    advanceServerGenerationDuringDataRequest?: boolean;
    serverProtocolVersion?: number | null;
}>;

afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

async function loadClient(options: ClientHarnessOptions = {}) {
    vi.resetModules();
    let current = true;
    let generation = 1;
    const retireCallbacks = new Set<() => void>();
    const lifetime = {
        scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => current,
        onRetire: (callback: () => void) => {
            retireCallbacks.add(callback);
            return { dispose: () => { retireCallbacks.delete(callback); } };
        },
    };
    const transport = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(
        async (path, init = {}) => {
            if (path === '/v1/account/encryption/currentness') {
                return new Response(JSON.stringify(options.currentness ?? plainCurrentness), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (options.retireDuringDataRequest === true || options.retireDuringDataRequest === path) {
                current = false;
                for (const callback of [...retireCallbacks]) callback();
            }
            if (options.advanceServerGenerationDuringDataRequest) generation += 1;
            if (!options.responseForDataPath && path === '/v1/plugins/data/get') {
                return new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return options.responseForDataPath?.(path, init) ?? new Response(JSON.stringify({
                status: 'updated',
                results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
                changeCursor: 19,
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        },
    );
    const activeRequest = vi.fn();
    const captureAuthority = vi.fn(async () => ({
        scope: lifetime.scope,
        context: {
            token: 'account-token',
            targetServerUrl: 'https://server.example',
            ...(options.credentials ? { credentials: options.credentials } : {}),
        },
        request: transport,
    }));

    vi.doMock('@/sync/domains/scope/activeServerAccountScope', () => ({
        captureActiveServerAccountScopeLifetime: () => lifetime,
    }));
    vi.doMock('@/sync/domains/server/serverRuntime', async (importOriginal) => ({
        ...await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>(),
        getActiveServerSnapshot: () => ({
            serverId: lifetime.scope.serverId,
            serverUrl: 'https://server.example',
            generation,
        }),
    }));
    vi.doMock('@/sync/api/session/apiSocket', () => ({ apiSocket: { request: activeRequest } }));
    vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
        captureServerRequestAuthorityForServerAccountScope: captureAuthority,
    }));

    if (options.homeIdentityId) {
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const { installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
        const locks = installWebLockManagerMock();
        try {
            const home = await adoptHomeProfile({ source: 'manual', descriptor: {
                v: 1, revision: 1, homeServerIdentityId: options.homeIdentityId,
                canonicalServerUrl: 'https://server.example', endpoints: [{ kind: 'https', url: 'https://server.example' }],
            } });
            lifetime.scope.serverId = home.id;
        } finally { locks.restore(); }
    }

    const client = await import('./activePluginCollectionClient');
    const { publishActivePluginCollectionChanges } = await import(
        './queryPluginCollectionUiQuery'
    );
    if (options.serverProtocolVersion !== null) {
        const { recordAccountStoredContentServerRequirements } = await import(
            '@/sync/http/accountStoredContentCompatibility'
        );
        recordAccountStoredContentServerRequirements({
            serverUrl: 'https://server.example',
            requirements: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: options.serverProtocolVersion ?? 3,
                declarationTransport: 'http-header-and-socket-auth-v1',
            },
        });
    }

    return {
        ...client,
        accountLifetime: lifetime,
        publishActivePluginCollectionChanges,
        activeRequest,
        captureAuthority,
        transport,
        retireScope: () => {
            current = false;
            for (const callback of [...retireCallbacks]) callback();
        },
        advanceGeneration: () => { generation += 1; },
    };
}

async function loadCrossAccountLifetimeHarness() {
    vi.resetModules();
    let activeAccount: 'a' | 'b' = 'a';
    let accountACurrent = true;
    const accountALifetime = {
        scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => accountACurrent,
        onRetire: (_callback: () => void) => ({ dispose() {} }),
    };
    const accountBLifetime = {
        scope: { serverId: 'server-a', accountId: 'account-b' },
        isCurrent: () => true,
        onRetire: (_callback: () => void) => ({ dispose() {} }),
    };
    const accountATransport = vi.fn(async (path: string) => {
        if (path === '/v1/account/encryption/currentness') {
            return new Response(JSON.stringify(plainCurrentness), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (path === '/v1/plugins/data/contract') {
            return new Response(JSON.stringify({ access: 'writable', contract }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        throw new Error(`Unexpected Account A Data path: ${path}`);
    });
    const accountBTransport = vi.fn(async (path: string) => {
        if (path === '/v1/account/encryption/currentness') {
            return new Response(JSON.stringify(plainCurrentness), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (path === '/v1/plugins/data/mutate') {
            return new Response(JSON.stringify({
                status: 'updated',
                results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
                changeCursor: 19,
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        throw new Error(`Unexpected Account B Data path: ${path}`);
    });

    vi.doMock('@/sync/domains/scope/activeServerAccountScope', () => ({
        captureActiveServerAccountScopeLifetime: () => activeAccount === 'a'
            ? accountALifetime
            : accountBLifetime,
    }));
    vi.doMock('@/sync/domains/server/serverRuntime', async (importOriginal) => ({
        ...await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>(),
        getActiveServerSnapshot: () => ({
            serverId: 'server-a',
            serverUrl: 'https://server.example',
            generation: 1,
        }),
    }));
    vi.doMock('@/sync/api/session/apiSocket', () => ({ apiSocket: { request: vi.fn() } }));
    vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
        captureServerRequestAuthorityForServerAccountScope: async (input: Readonly<{
            scope: { accountId: string };
        }>) => ({
            scope: input.scope,
            context: { token: `${input.scope.accountId}-token`, targetServerUrl: 'https://server.example' },
            request: input.scope.accountId === 'account-a'
                ? accountATransport
                : accountBTransport,
        }),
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
        ...client,
        accountALifetime,
        accountATransport,
        accountBTransport,
        switchToAccountB: () => {
            accountACurrent = false;
            activeAccount = 'b';
        },
    };
}

describe('active Account Collection direct client', () => {
    it('admits each logical row once when reading a Collection page', async () => {
        const rows = Array.from({ length: 50 }, (_, index) => ({
            rowId: `channel-${index}`, revision: 1,
            projection: { status: 'enabled', title: 'Operations' },
            content: { t: 'plain', v: { privateNote: 'retained', retired: { nested: true } } },
        }));
        const harness = await loadClient({ responseForDataPath: () => new Response(JSON.stringify({
            rows, changeCursor: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }) });
        const client = harness.createActivePluginCollectionClient({ contract });
        // loadClient resets modules. Observe the real compiler instance used by this client,
        // not a validator retained by the test file before that reset.
        const { compilePluginJsonSchema: compile } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
        const validate = compile(contract.schema);
        // AJV publishes its error bag once per real validation; keep all validation logic real.
        const descriptor = Object.getOwnPropertyDescriptor(validate, 'errors');
        let errors: unknown = Reflect.get(validate, 'errors');
        let admissions = 0;
        Object.defineProperty(validate, 'errors', { configurable: true,
            get: () => errors, set: (value: unknown) => { errors = value; admissions++; } });
        try {
            const page = await client.query({ indexId: 'by-status', prefix: ['enabled'], order: 'asc', limit: 50 });
            expect(page.status).toBe('ready');
            if (page.status !== 'ready') throw new Error('Expected an admitted Collection page');
            expect(page.rows).toHaveLength(rows.length);
            for (const row of page.rows) expect(row.value).toEqual({
                id: row.rowId, status: 'enabled', title: 'Operations', privateNote: 'retained',
            });
            expect(admissions).toBe(rows.length);
        } finally {
            if (descriptor) Object.defineProperty(validate, 'errors', descriptor);
            else Reflect.deleteProperty(validate, 'errors');
        }
    });

    it('keeps a resolved Account A client bound to Account A when global capture switches before its nested mutation', async () => {
        const harness = await loadCrossAccountLifetimeHarness();
        const resolved = await Reflect.apply(
            harness.createActivePluginCollectionClientForContractRef,
            undefined,
            [{
                ref: {
                    pluginId: contract.pluginId,
                    collectionId: contract.collectionId,
                    schemaVersion: contract.schemaVersion,
                    contractDigest: contract.contractDigest,
                },
                // The facade already captured this lifetime; this RED proves
                // nested canonical operations must retain it instead of
                // recapturing whichever Account becomes globally active.
                accountLifetime: harness.accountALifetime,
            }],
        );
        expect(resolved).toMatchObject({ status: 'ready' });
        if (typeof resolved !== 'object' || resolved === null) {
            throw new Error('Expected an Account A collection client.');
        }
        const activeClient = Reflect.get(resolved, 'client');
        if (typeof activeClient !== 'object' || activeClient === null) {
            throw new Error('Expected the resolved Account A client.');
        }
        const mutate = Reflect.get(activeClient, 'mutate');
        if (typeof mutate !== 'function') {
            throw new Error('Expected the resolved Account A mutation operation.');
        }

        harness.switchToAccountB();
        await expect(Reflect.apply(mutate, activeClient, [[{
            kind: 'put',
            expectedRevision: 'absent',
            value: {
                id: 'channel-1',
                status: 'enabled',
                title: 'Must not write Account B',
            },
        }]])).resolves.toEqual({
            status: 'unavailable',
            reason: 'account-scope-changed',
        });
        expect(harness.accountATransport).not.toHaveBeenCalledWith('/v1/plugins/data/mutate', expect.anything());
        expect(harness.accountBTransport).not.toHaveBeenCalledWith('/v1/plugins/data/mutate', expect.anything());
    });

    it('resolves an exact release-admitted contract through scoped Account authority before CAS', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/contract'
                ? new Response(JSON.stringify({ access: 'writable', contract }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                    status: 'updated',
                    results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
                    changeCursor: 19,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const resolved = await harness.createActivePluginCollectionClientForContractRef({
            ref: {
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
        });

        expect(resolved).toMatchObject({
            status: 'ready',
            contract: {
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
            client: expect.objectContaining({ mutate: expect.any(Function) }),
        });
        if (resolved.status !== 'ready') throw new Error('Expected an admitted collection client.');

        await expect(resolved.client.mutate([{
            kind: 'put',
            expectedRevision: 1,
            value: {
                id: 'channel-1',
                status: 'enabled',
                title: 'Offline CAS',
                privateNote: 'host-stamped contract only',
            },
        }])).resolves.toMatchObject({
            status: 'updated',
            results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
        });

        const contractCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/contract');
        expect(contractCall).toBeDefined();
        expect(JSON.parse(String(contractCall?.[1]?.body))).toEqual({
            ref: {
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
        });
        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        expect(mutationCall).toBeDefined();
        expect(JSON.parse(String(mutationCall?.[1]?.body))).toMatchObject({
            writerContext: {
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
        });
    });

    it.each(['contract', 'get', 'query', 'mutation-resource-key'] as const)(
        'keeps a Collection HTTP 503 retryable during %s reads',
        async (operation) => {
            const harness = await loadClient({
                ...(operation === 'mutation-resource-key'
                    ? { credentials: e2eeCredentials, currentness: e2eeCurrentness } : {}),
                responseForDataPath: () => new Response(JSON.stringify({ error: 'database_connection_unavailable' }), {
                    status: 503,
                    headers: { 'Content-Type': 'application/json' },
                }),
            });
            const collection = harness.createActivePluginCollectionClient({ contract });
            const outcome = operation === 'contract'
                ? harness.createActivePluginCollectionClientForContractRef({ ref: {
                    pluginId: contract.pluginId,
                    collectionId: contract.collectionId,
                    schemaVersion: contract.schemaVersion,
                    contractDigest: contract.contractDigest,
                } })
                : operation === 'get'
                    ? collection.get('channel-1')
                    : operation === 'query'
                        ? collection.query({ indexId: 'by-status', prefix: ['enabled'], order: 'asc' })
                        : collection.mutate([{
                            kind: 'put',
                            expectedRevision: 1,
                            value: { id: 'channel-1', status: 'enabled', title: 'Ops channel' },
                        }]);
            await expect(outcome).resolves.toEqual({ status: 'unavailable', reason: 'transport-unavailable' });
        },
    );

    it('prepares an admitted contract schema once per digest and re-prepares a changed schema', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/contract'
                ? new Response(JSON.stringify({ access: 'writable', contract }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                }),
        });
        const ref = {
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion,
            contractDigest: contract.contractDigest,
        };
        // Count every property read of the schema graph while clients are created.
        let schemaReads = 0;
        const count = <T extends object>(value: T): T => new Proxy(value, {
            get(target, key, receiver) {
                schemaReads++;
                const field = Reflect.get(target, key, receiver);
                return field !== null && typeof field === 'object' ? count(field) : field;
            },
            ownKeys(target) {
                schemaReads++;
                return Reflect.ownKeys(target);
            },
            getOwnPropertyDescriptor(target, key) {
                schemaReads++;
                const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
                return descriptor && descriptor.value !== null && typeof descriptor.value === 'object'
                    ? { ...descriptor, value: count(descriptor.value) } : descriptor;
            },
        });
        const counted = { ...contract, schema: count(structuredClone(contract.schema)) };
        // Creating clients and reading no row (an absent get) never compiles the schema.
        await harness.createActivePluginCollectionClient({ contract: counted }).get('channel-1');
        await harness.createActivePluginCollectionClient({ contract: counted }).get('channel-1');
        const beforeFirstValidation = schemaReads;
        // A value validation is the first consumer; later clients reuse that preparation.
        const writer = harness.createActivePluginCollectionClient({ contract: counted });
        const invalid = { kind: 'put' as const, expectedRevision: 1 as const, value: { id: 'channel-1', status: 'unknown', title: 'x' } };
        await writer.mutate([invalid as never]);
        const firstPreparation = schemaReads;
        await harness.createActivePluginCollectionClient({ contract: counted }).mutate([invalid as never]);
        await harness.createActivePluginCollectionClient({ contract: counted }).mutate([invalid as never]);
        expect({ beforeFirstValidation, firstPreparation: firstPreparation > 0, repeatedPreparations: schemaReads - firstPreparation })
            .toEqual({ beforeFirstValidation: 0, firstPreparation: true, repeatedPreparations: 0 });

        // Each contract read answers with a fresh wire body of equal content.
        const first = await harness.createActivePluginCollectionClientForContractRef({ ref });
        const second = await harness.createActivePluginCollectionClientForContractRef({ ref });
        if (first.status !== 'ready' || second.status !== 'ready') throw new Error('Expected admitted contracts.');
        // The second equal contract read reuses the first admitted contract.
        expect(second.contract).toBe(first.contract);

        // Equal digest, changed schema: the changed schema is compiled, never the retained one.
        const { privateNote: _privateNote, ...narrowedProperties } = contract.schema.properties ?? {};
        const narrowed = harness.createActivePluginCollectionClient({
            contract: { ...contract, schema: { ...contract.schema, properties: narrowedProperties } },
        });
        await expect(narrowed.mutate([{
            kind: 'put',
            expectedRevision: 1,
            value: { id: 'channel-1', status: 'enabled', title: 'Narrowed', privateNote: 'undeclared' },
        }])).resolves.toMatchObject({ status: 'rejected', code: 'collection_mutation_invalid' });
        expect(harness.transport.mock.calls.filter(([path]) => path === '/v1/plugins/data/mutate')).toHaveLength(0);
    });

    it('lets a compatible reader retire a row without putting new content', async () => {
        const oldContract = { ...contract, schemaVersion: 1, contractDigest: 'B'.repeat(43) };
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/contract'
                ? new Response(JSON.stringify({ access: 'readOnly', contract: oldContract }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify(path === '/v1/plugins/data/mutate' ? {
                    status: 'updated', results: [{ rowId: 'channel-old', revision: 2, deleted: true }], changeCursor: 10,
                } : { rows: [], changeCursor: 9 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                }),
        });
        const resolved = await harness.createActivePluginCollectionClientForContractRef({
            ref: {
                pluginId: oldContract.pluginId,
                collectionId: oldContract.collectionId,
                schemaVersion: oldContract.schemaVersion,
                contractDigest: oldContract.contractDigest,
            },
        });
        expect(resolved).toMatchObject({ status: 'ready', access: 'readOnly' });
        if (resolved.status !== 'ready') throw new Error('Expected a read-only collection client.');

        await expect(resolved.client.query({ indexId: 'by-status', order: 'asc' }))
            .resolves.toMatchObject({ status: 'ready', rows: [] });
        await expect(resolved.client.mutate([{
            kind: 'put',
            expectedRevision: 'absent',
            value: { id: 'channel-old', status: 'enabled', title: 'No write' },
        }])).resolves.toEqual({ status: 'unavailable', reason: 'writer-contract-unavailable' });
        expect(harness.transport).not.toHaveBeenCalledWith('/v1/plugins/data/mutate', expect.anything());
        await expect(resolved.client.mutate([{ kind: 'delete', rowId: 'channel-old', expectedRevision: 1 }]))
            .resolves.toMatchObject({ status: 'updated', results: [{ rowId: 'channel-old', deleted: true }] });
    });

    it('rejects a persisted scalar-root contract before creating a direct row client', async () => {
        const invalidContract = {
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion,
            contractDigest: contract.contractDigest,
            rowIdField: contract.rowIdField,
            schema: { type: 'string' },
            serverReadable: contract.serverReadable,
            indexes: contract.indexes,
            uiQueries: contract.uiQueries,
            relations: contract.relations,
            readableSchemaVersions: contract.readableSchemaVersions,
        };
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/contract'
                ? new Response(JSON.stringify({ access: 'writable', contract: invalidContract }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                    status: 'updated',
                    results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
                    changeCursor: 19,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });

        await expect(harness.createActivePluginCollectionClientForContractRef({
            ref: {
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
        })).resolves.toEqual({ status: 'unavailable', reason: 'response-invalid' });
    });

    it('opens retained rows with unknown fields while keeping mutation admission strict', async () => {
        let status = 'enabled';
        const harness = await loadClient({ responseForDataPath: () => new Response(JSON.stringify({
            absenceEpoch: 0,
            row: { rowId: 'channel-1', revision: 1, projection: { status, title: 'Ops channel' },
                content: { t: 'plain', v: { privateNote: 'kept', retired: { nested: true } } } },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }) });
        const collection = harness.createActivePluginCollectionClient({ contract });
        await expect(collection.get('channel-1')).resolves.toMatchObject({ status: 'ready', row: {
            value: { id: 'channel-1', status: 'enabled', title: 'Ops channel', privateNote: 'kept' },
        } });
        const opened = await collection.get('channel-1');
        if (opened.status === 'ready' && opened.row) expect(opened.row.value).not.toHaveProperty('retired');
        status = 'invalid-known-status';
        await expect(collection.get('channel-1')).resolves.toEqual({ status: 'unavailable', reason: 'account-content-mismatch' });
        await expect(collection.mutate([{ kind: 'put', expectedRevision: 1,
            value: { id: 'channel-1', status: 'enabled', title: 'Ops channel', retired: true },
        }])).resolves.toMatchObject({ status: 'rejected' });
    });

    it('queries and CAS-mutates one admitted collection through the scoped Account authority', async () => {
        const queryRow = {
            rowId: 'channel-1',
            revision: 1,
            content: { t: 'plain' as const, v: { pendingMachineReconciliation: true, privateNote: 'offline' } },
            projection: { status: 'enabled', title: 'Ops channel' },
        };
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/query'
                ? new Response(JSON.stringify({ rows: [queryRow], nextCursor: 'opaque-next', changeCursor: 18 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                    status: 'updated',
                    results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
                    changeCursor: 19,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.query({
            indexId: 'by-status',
            prefix: ['enabled'],
            order: 'asc',
            limit: 20,
        })).resolves.toEqual({
            status: 'ready',
            rows: [{
                rowId: 'channel-1',
                revision: 1,
                value: {
                    id: 'channel-1',
                    status: 'enabled',
                    title: 'Ops channel',
                    pendingMachineReconciliation: true,
                    privateNote: 'offline',
                },
            }],
            nextCursor: 'opaque-next',
            changeCursor: 18,
        });

        await expect(collection.mutate([{
            kind: 'put',
            expectedRevision: 1,
            value: {
                id: 'channel-1',
                status: 'disabled',
                title: 'Ops channel',
                pendingMachineReconciliation: true,
                privateNote: 'saved while daemon was offline',
            },
        }])).resolves.toEqual({
            status: 'updated',
            results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
            changeCursor: 19,
        });

        expect(harness.activeRequest).not.toHaveBeenCalled();
        expect(harness.captureAuthority).toHaveBeenCalledWith({
            scope: { serverId: 'server-a', accountId: 'account-a' },
            activeRequest: expect.any(Function),
        });
        const queryCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/query');
        expect(queryCall).toBeDefined();
        expect(JSON.parse(String(queryCall?.[1]?.body))).toEqual({
            pluginId: 'example.channels',
            collectionId: 'channel-state',
            readerContext: {
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
            indexId: 'by-status',
            prefix: ['enabled'],
            order: 'asc',
            limit: 20,
        });
        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        expect(mutationCall).toBeDefined();
        const mutation = JSON.parse(String(mutationCall?.[1]?.body));
        expect(mutation).toMatchObject({
            pluginId: 'example.channels',
            collectionId: 'channel-state',
            writerContext: {
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
            operations: [{
                kind: 'put',
                rowId: 'channel-1',
                expectedRevision: 1,
                projection: { status: 'disabled', title: 'Ops channel' },
                content: {
                    t: 'plain',
                    v: {
                        pendingMachineReconciliation: true,
                        privateNote: 'saved while daemon was offline',
                    },
                },
            }],
        });
        expect(new Headers(mutationCall?.[1]?.headers).get(
            ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
        )).toBe(String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION));
    });

    it('serializes a live-row batch assertion without giving the UI adapter a write path', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/get'
                ? new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                status: 'updated',
                results: [{ rowId: 'channel-written', revision: 1, deleted: false }],
                changeCursor: 20,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.mutate([
            { kind: 'assert', rowId: 'channel-current', expectedRevision: 4 },
            {
                kind: 'put',
                expectedRevision: 'absent',
                value: {
                    id: 'channel-written',
                    status: 'enabled',
                    title: 'Writes only this row',
                    privateNote: 'leave assertion row unchanged',
                },
            },
        ])).resolves.toEqual({
            status: 'updated',
            results: [{ rowId: 'channel-written', revision: 1, deleted: false }],
            changeCursor: 20,
        });

        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        expect(mutationCall).toBeDefined();
        const mutation = JSON.parse(String(mutationCall?.[1]?.body));
        expect(mutation.operations).toEqual([
            { kind: 'assert', rowId: 'channel-current', expectedRevision: 4 },
            {
                kind: 'put',
                rowId: 'channel-written',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 0,
                projection: { status: 'enabled', title: 'Writes only this row' },
                content: { t: 'plain', v: { privateNote: 'leave assertion row unchanged' } },
            },
        ]);
    });

    it('settles an exact forget conflict in one request instead of re-reading a hidden tombstone', async () => {
        let forgetCalls = 0;
        const harness = await loadClient({
            responseForDataPath: (path) => {
                // A newer tombstone never appears in a direct read, so a
                // freshness re-read cannot resolve a revision conflict. The
                // exact-revision answer is final.
                if (path === '/v1/plugins/data/forget') {
                    forgetCalls += 1;
                    return new Response(JSON.stringify({ status: 'conflict' }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error(`Unexpected Collection path: ${path}`);
            },
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.forget('channel-1', 2)).resolves.toEqual({ status: 'conflict' });
        expect(forgetCalls).toBe(1);
        expect(JSON.parse(String(harness.transport.mock.calls.find(
            ([path]) => path === '/v1/plugins/data/forget',
        )?.[1]?.body))).toEqual({
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            writerContext: {
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            },
            rowId: 'channel-1',
            expectedRevision: 2,
        });
    });

    it('forgets consecutive exact rows of one Collection without a shared caller witness', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/forget') {
                    return new Response(JSON.stringify({ status: 'forgotten' }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error(`Unexpected Collection path: ${path}`);
            },
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.forget('channel-1', 2)).resolves.toEqual({ status: 'forgotten' });
        await expect(collection.forget('channel-2', 5)).resolves.toEqual({ status: 'forgotten' });
        expect(harness.transport.mock.calls
            .filter(([path]) => path === '/v1/plugins/data/forget')
            .map(([, init]) => JSON.parse(String(init?.body)).expectedRevision)).toEqual([2, 5]);
    });

    it('keeps an absent-create epoch conflict a caller-visible mutation conflict', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/get') {
                    return new Response(JSON.stringify({ row: null, absenceEpoch: 9 }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                if (path === '/v1/plugins/data/mutate') {
                    return new Response(JSON.stringify({
                        status: 'conflict',
                        conflicts: [{ rowId: 'channel-stale', revision: null, deleted: false }],
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                throw new Error(`Unexpected Collection path: ${path}`);
            },
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.mutate([{
            kind: 'put',
            expectedRevision: 'absent',
            value: {
                id: 'channel-stale',
                status: 'enabled',
                title: 'Stale absence observation',
            },
        }])).resolves.toEqual({
            status: 'conflict',
            conflicts: [{ rowId: 'channel-stale', revision: null, deleted: false }],
        });
        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        expect(mutationCall).toBeDefined();
        expect(JSON.parse(String(mutationCall?.[1]?.body)).operations).toEqual([
            expect.objectContaining({
                rowId: 'channel-stale',
                expectedRevision: 'absent',
                expectedAbsenceEpoch: 9,
            }),
        ]);
    });

    it('lets a caller retry a response-lost forget through the same idempotent request', async () => {
        let forgetAttempts = 0;
        const harness = await loadClient({
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/forget') {
                    forgetAttempts += 1;
                    if (forgetAttempts === 1) throw new Error('response lost after committed forget');
                    return new Response(JSON.stringify({ status: 'forgotten' }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error(`Unexpected Collection path: ${path}`);
            },
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.forget('channel-retry', 4)).resolves.toMatchObject({
            status: 'unavailable',
        });
        await expect(collection.forget('channel-retry', 4)).resolves.toEqual({ status: 'forgotten' });
        const bodies = harness.transport.mock.calls
            .filter(([path]) => path === '/v1/plugins/data/forget')
            .map(([, init]) => JSON.parse(String(init?.body)));
        expect(bodies).toEqual([
            expect.objectContaining({ rowId: 'channel-retry', expectedRevision: 4 }),
            expect.objectContaining({ rowId: 'channel-retry', expectedRevision: 4 }),
        ]);
        expect(bodies.every((body) => !('expectedAbsenceEpoch' in body))).toBe(true);
    });

    it.each([null, 13])('preserves predecessor reads and seals Collection writes with the admitted Account policy (%s)', async (writeV2At) => {
        const encryptedRow = {
            rowId: 'channel-1',
            revision: 4,
            content: {
                t: 'encrypted' as const,
                c: sealPluginCollectionPrivatePayloadV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: e2eeMaterial,
                    payload: { pendingMachineReconciliation: true, privateNote: 'encrypted' },
                    randomBytes: (length) => new Uint8Array(length).fill(3),
                }),
            },
            projection: { status: 'enabled', title: 'Ops channel' },
        };
        const harness = await loadClient({
            currentness: { ...e2eeCurrentness, accountScopedWriteV2At: writeV2At },
            credentials: e2eeCredentials,
            responseForDataPath: (path) => path === '/v1/plugins/data/get'
                ? new Response(JSON.stringify({ row: encryptedRow, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                    status: 'updated',
                    results: [{ rowId: 'channel-1', revision: 5, deleted: false }],
                    changeCursor: 23,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.get('channel-1')).resolves.toEqual({
            status: 'ready',
            absenceEpoch: 0,
            row: {
                rowId: 'channel-1',
                revision: 4,
                value: {
                    id: 'channel-1',
                    status: 'enabled',
                    title: 'Ops channel',
                    pendingMachineReconciliation: true,
                    privateNote: 'encrypted',
                },
            },
        });
        await expect(collection.mutate([{
            kind: 'put',
            expectedRevision: 4,
            value: {
                id: 'channel-1',
                status: 'disabled',
                title: 'Ops channel',
                privateNote: 'new encrypted private data',
            },
        }])).resolves.toMatchObject({ status: 'updated' });

        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        const mutation = JSON.parse(String(mutationCall?.[1]?.body));
        expect(mutation.operations[0].content.t).toBe('encrypted');
        expect(openAccountScopedBlobCiphertext({
            kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: { ...e2eeMaterial, contentRoot: deriveAccountContentRootV2(e2eeSecret) },
            ciphertext: mutation.operations[0].content.c,
        })).toMatchObject({
            format: writeV2At === null ? 'account_scoped_v1' : 'account_scoped_v2',
            value: { privateNote: 'new encrypted private data' },
        });
        expect(mutation.operations[0].projection).toEqual({ status: 'disabled', title: 'Ops channel' });
    });

    it.each([true, false])('uses the admitted rotated-only Collection root (matches=%s)', async (matches) => {
        const contentRoot = deriveAccountContentRootV2(e2eeSecret);
        const locator = new Uint8Array(32).fill(70);
        const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(locator);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const harness = await loadClient({
            homeIdentityId: 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z',
            credentials: { ...e2eeCredentials, token: 'e30.eyJzdWIiOiJhY2NvdW50LWEifQ.signature',
                recoveryLocator: Buffer.from(locator).toString('base64url') },
            currentness: { ...e2eeCurrentness, signingKeyFingerprint, accountScopedWriteV2At: 13,
                rotatedContentKeyFingerprint: matches ? computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey)
                    : signingKeyFingerprint },
        });
        const collection = harness.createActivePluginCollectionClient({ contract });
        const result = await collection.mutate([{
            kind: 'put', expectedRevision: 'absent',
            value: { id: 'channel-1', status: 'enabled', title: 'Ops channel', privateNote: 'rotated private value' },
        }]);
        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        if (!matches) {
            expect(result).toEqual({ status: 'unavailable', reason: 'account-encryption-material-unavailable' });
            expect(mutationCall).toBeUndefined();
            return;
        }
        expect(result).toMatchObject({ status: 'updated' });
        const mutation = PluginCollectionMutationRequestV1Schema.parse(JSON.parse(String(mutationCall?.[1]?.body)));
        const operation = mutation.operations[0];
        if (operation?.kind !== 'put' || operation.content.t !== 'encrypted') throw new Error('Expected encrypted Collection value');
        expect(openAccountScopedBlobCiphertext({ kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: { type: 'contentRoot', contentRoot }, ciphertext: operation.content.c })).toMatchObject({
            format: 'account_scoped_v2', value: { privateNote: 'rotated private value' },
        });
    });

    it.for(['current', 'timeout', 'cancelled', 'retired', 'sharing-owner', 'sharing-resource'] as const)(
        'opens one private Collection page across two replacements or preserves its read failure (%s)', async (result, { onTestFinished }) => {
            const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
            const accountId = 'account-a';
            const originalSecret = new Uint8Array(32).fill(44);
            const intermediateRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(45));
            const currentSecret = new Uint8Array(32).fill(46);
            const currentRoot = deriveAccountContentRootV2(currentSecret);
            const rotated = await createRotatedRecoveryAccountFixture({
                homeId, accountId, previousSecret: originalSecret, currentSecret,
                additionalPredecessorRoots: [intermediateRoot],
            });
            const claims = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
            const credentials = {
                token: `e30.${claims}.signature`,
                secret: Buffer.from(currentSecret).toString('base64url'),
                recoveryLocator: rotated.recoveryLocator,
                legacyContentKey: rotated.legacyContentKey,
            };
            const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 13 });
            const row = (rowId: string, contentRoot: Uint8Array) => ({
                rowId, revision: 1, projection: { status: 'enabled', title: 'Private channel' },
                content: {
                    t: 'encrypted' as const,
                    c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy,
                        material: { type: 'contentRoot', contentRoot },
                        payload: { privateNote: rowId },
                        randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
                    }),
                },
            });
            const current = row('current', currentRoot);
            const retained = row('original', deriveAccountContentRootV2(originalSecret));
            const rows = [current, row('intermediate', intermediateRoot), retained];
            const shared = result === 'sharing-resource' ? await (async () => {
                const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(intermediateRoot));
                recipient.secretKey.fill(0);
                const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
                const dataKey = randomBytes(32);
                const row = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (value): value is typeof value => true,
                    value: { id: retained.rowId, ...retained.projection, privateNote: retained.rowId }, encryptionMode: 'e2ee',
                    material: null, writePolicy: null, resourceDataKey: dataKey, ownerAccountId: accountId, randomBytes });
                if (row.status !== 'encoded') throw new Error('Expected the sharing row writer to encode the fixture');
                const { encryptedDataKey } = await sealAccountRecipientDataKey({ purpose: 'collection', dataKey, randomBytes,
                    recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1({
                        ...rotated.historyResponse.binding, xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url'),
                    }) } });
                dataKey.fill(0);
                return { ownerAccountId: accountId, pluginId: contract.pluginId, collectionId: contract.collectionId,
                    rowId: row.rowId, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey,
                    row: { rowId: row.rowId, revision: retained.revision, content: row.content, projection: row.projection } };
            })() : undefined;
            const harness = await loadClient({
                homeIdentityId: homeId,
                credentials,
                currentness: { ...rotated.currentness, accountScopedWriteV2At: 13 },
                responseForDataPath: (path, init) => {
                    if (path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1) {
                        const rowId = JSON.parse(String(init?.body)).rowId;
                        const stored = shared && rowId === shared.rowId ? { ...shared.row, encryptedDataKey: shared.encryptedDataKey } : current;
                        return Response.json({ row: stored, absenceEpoch: 0 });
                    }
                    if (path === '/v1/plugins/data/query') return Response.json({ rows, changeCursor: 13 });
                    if (path === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get) return Response.json(shared ?? {
                        ownerAccountId: accountId, pluginId: contract.pluginId, collectionId: contract.collectionId,
                        rowId: retained.rowId, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null, row: retained,
                    });
                    if (shared && path === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.census) return Response.json({
                        ownerAccountId: shared.ownerAccountId, pluginId: shared.pluginId, collectionId: shared.collectionId,
                        rowId: shared.rowId, encryptionMode: shared.encryptionMode, access: shared.access, recipients: [],
                        dataEncryptionKey: shared.encryptedDataKey, callerDataEncryptionKey: shared.encryptedDataKey,
                    });
                    if (shared && path === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.put) return Response.json(shared);
                    if (shared && path === PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1) return Response.json({
                        status: 'updated', changeCursor: 14, results: [{ rowId: shared.rowId, revision: 2, deleted: false }],
                    });
                    if (shared && path === PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1) return Response.json({
                        rows: [{ ...shared.row, encryptedDataKey: shared.encryptedDataKey, alreadyStaged: false }],
                    });
                    if (shared && path === PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1) {
                        return Response.json({ results: [{ status: 'staged' }] });
                    }
                    if (shared && path === PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1) {
                        return Response.json({ status: 'retired' });
                    }
                    throw new Error(`Unexpected Collection request ${path}`);
                },
            });
            const { ServerFetchReadTimeoutError } = await import('@/sync/http/client');
            const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            const timeout = new ServerFetchReadTimeoutError();
            const cancellation = new AbortController();
            const fetchHistory = vi.fn(async (init?: RequestInit) => {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                expect(JSON.parse(String(init?.body))).toEqual({ homeId, accountId, locator: rotated.recoveryLocator });
                if (result === 'cancelled') cancellation.abort();
                if (result === 'retired') harness.retireScope();
                if (result !== 'current' && result !== 'sharing-owner' && result !== 'sharing-resource') throw timeout;
                return Response.json(rotated.historyResponse);
            });
            setRuntimeFetch(async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return fetchHistory(init);
                if (path === '/v1/features/authenticated') {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
                }
                throw new Error(`Unexpected scoped Home request: ${path}`);
            });
            onTestFinished(resetRuntimeFetch);
            const collection = harness.createActivePluginCollectionClient({ contract });
            await expect(collection.get(current.rowId)).resolves.toMatchObject({
                status: 'ready', row: { value: { privateNote: 'current' } },
            });
            expect(fetchHistory).not.toHaveBeenCalled();
            if (result === 'sharing-owner') {
                await expect(collection.sharing.get({ ownerAccountId: accountId, rowId: retained.rowId })).resolves.toEqual({
                    ownerAccountId: accountId, access: 'owner', rowId: retained.rowId, revision: retained.revision,
                    value: { id: retained.rowId, ...retained.projection, privateNote: retained.rowId },
                });
                expect(fetchHistory).toHaveBeenCalledTimes(1);
                return;
            }

            if (shared) {
                const address = { ownerAccountId: accountId, rowId: retained.rowId };
                const value = { id: retained.rowId, ...retained.projection, privateNote: retained.rowId };
                await expect(collection.sharing.get(address)).resolves.toEqual({ ...address, access: 'owner', revision: 1, value });
                // A write first renews the owner's own key copy, and this Home offers no proof of that key:
                // nothing is written.
                await expect.soft(collection.sharing.put({ ownerAccountId: accountId, value, expectedRevision: 1 }))
                    .rejects.toMatchObject({ code: 'recipient_key_unavailable' });
                const sharingRequests = harness.transport.mock.calls.map(([path]) => path).filter(path => path.includes('/sharing/'));
                expect.soft(sharingRequests).toEqual([PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get, PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get,
                    PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.census]);
                await expect.soft(collection.mutate([{ kind: 'put', value, expectedRevision: 1 }]))
                    .resolves.toMatchObject({ status: 'unavailable', reason: 'account-content-mismatch' });
                const migration = { id: 'retain-private-note', fromSchemaVersion: 1, toSchemaVersion: 2 };
                const targetContract = normalizePluginAccountCollectionContractV1({ pluginId: contract.pluginId, contribution: {
                    id: contract.collectionId, schemaVersion: 2, rowIdField: contract.rowIdField, schema: contract.schema,
                    identityFields: contract.identityFields && [...contract.identityFields], serverReadable: [...contract.serverReadable],
                    indexes: contract.indexes.map(index => ({ ...index, fields: [...index.fields] })),
                    uiQueries: [], relations: [], migrations: [migration], readableSchemaVersions: [1],
                } });
                const reference = ({ pluginId, collectionId, schemaVersion, contractDigest }: typeof contract) => ({
                    pluginId, collectionId, schemaVersion, contractDigest,
                });
                const { createActivePluginCollectionCandidatePreparation } = await import('./candidatePluginCollectionPreparation');
                const candidate = createActivePluginCollectionCandidatePreparation({ candidate: {
                    accountLifetime: harness.accountLifetime, sourceContract: contract, targetContract, isCurrent: () => true,
                    collectionMigrations: { [contract.collectionId]: [{ ...migration, migrate: value => value }] },
                    binding: { source: reference(contract), target: reference(targetContract),
                        candidate: { releaseVersion: '2.0.0', artifactDigest: `sha256:${'a'.repeat(64)}` } },
                } });
                onTestFinished(async () => { await candidate.retire(); });
                await expect(candidate.prepare()).resolves.toMatchObject({ kind: 'rejected', code: 'collection_candidate_preparation_source_invalid' });
                const paths = harness.transport.mock.calls.map(([path]) => path);
                expect(paths).toContain(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1);
                expect(paths).not.toContain(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1);
                expect(paths).not.toContain(PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1);
                expect(fetchHistory).toHaveBeenCalledTimes(1);
                return;
            }
            const page = collection.query({ indexId: 'by-status', prefix: ['enabled'], limit: rows.length, order: 'asc' },
                { signal: cancellation.signal });
            if (result === 'current') {
                await expect(page).resolves.toEqual({
                    status: 'ready', changeCursor: 13,
                    rows: rows.map(({ rowId, revision, projection }) => ({
                        rowId, revision, value: { id: rowId, ...projection, privateNote: rowId },
                    })),
                });
            } else if (result === 'timeout') {
                await expect(page).rejects.toBe(timeout);
            } else {
                await expect(page).resolves.toEqual({
                    status: 'unavailable', reason: result === 'cancelled' ? 'operation-cancelled' : 'account-scope-changed',
                });
            }
            expect(harness.transport.mock.calls.filter(([path]) => path === '/v1/plugins/data/query')).toHaveLength(1);
            expect(fetchHistory).toHaveBeenCalledTimes(1);
        },
    );

    it('refuses E2EE collection access when scoped credentials do not match current Account material', async () => {
        const otherMaterial = { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) };
        const harness = await loadClient({
            currentness: {
                ...e2eeCurrentness,
                contentKeyFingerprint:
                    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                        createAccountScopedCryptoMaterialSnapshotV1({
                            accountEncryptionMode: 'e2ee',
                            material: otherMaterial,
                        }).contentPublicKeyFingerprint,
                    ),
            },
            credentials: e2eeCredentials,
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.get('channel-1')).resolves.toEqual({
            status: 'unavailable',
            reason: 'account-encryption-material-unavailable',
        });
        expect(harness.transport.mock.calls.map(([path]) => path)).toEqual([
            '/v1/account/encryption/currentness',
        ]);
    });

    it('returns the server conflict without retrying a rejected CAS', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/get'
                ? new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                status: 'conflict',
                conflicts: [{ rowId: 'channel-1', revision: 5, deleted: false }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.mutate([{
            kind: 'delete',
            rowId: 'channel-1',
            expectedRevision: 4,
        }])).resolves.toEqual({
            status: 'conflict',
            conflicts: [{ rowId: 'channel-1', revision: 5, deleted: false }],
        });
        expect(harness.transport.mock.calls.filter(([path]) => path === '/v1/plugins/data/mutate')).toHaveLength(1);
    });

    it('returns a bounded ordinary-query continuation for a restricted relation delete', async () => {
        const harness = await loadClient({
            responseForDataPath: () => new Response(JSON.stringify({
                error: 'collection_relation_restricted',
                dependentCount: 1,
                continuation: {
                    pluginId: 'example.projects-tasks',
                    collectionId: 'tasks',
                    relationId: 'project',
                    target: { collectionId: 'projects', rowId: 'project-1' },
                    query: {
                        indexId: 'by-project',
                        prefix: ['project-1'],
                        order: 'asc',
                        limit: 200,
                    },
                },
            }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.mutate([{
            kind: 'delete',
            rowId: 'channel-1',
            expectedRevision: 4,
        }])).resolves.toEqual({
            status: 'rejected',
            code: 'collection_relation_restricted',
            relationRestriction: {
                dependentCount: 1,
                continuation: {
                    pluginId: 'example.projects-tasks',
                    collectionId: 'tasks',
                    relationId: 'project',
                    target: { collectionId: 'projects', rowId: 'project-1' },
                    query: {
                        indexId: 'by-project',
                        prefix: ['project-1'],
                        order: 'asc',
                        limit: 200,
                    },
                },
            },
        });
    });

    it.each([
        'collection_index_not_ready', 'collection_update_required',
        'collection_content_mode_mismatch', 'collection_contract_inconsistent',
    ])('preserves %s as the direct Collection read result without retrying', async code => {
        const harness = await loadClient({ responseForDataPath: () => Response.json({ error: code }, { status: 409 }) });
        const collection = harness.createActivePluginCollectionClient({ contract });
        await expect(collection.get('channel-1')).resolves.toEqual({ status: 'rejected', code });
        await expect(collection.query({ indexId: contract.indexes[0]!.id, order: 'asc' }))
            .resolves.toEqual({ status: 'rejected', code });
        expect(harness.transport.mock.calls.filter(([path]) => path === '/v1/plugins/data/get')).toHaveLength(1);
        expect(harness.transport.mock.calls.filter(([path]) => path === '/v1/plugins/data/query'))
            .toHaveLength(code === 'collection_update_required' ? 0 : 1);
    });

    it('preserves a typed app update refusal from exact Collection reader admission', async () => {
        const harness = await loadClient({ responseForDataPath: () => new Response(JSON.stringify({
            error: 'collection_update_required',
        }), { status: 409, headers: { 'Content-Type': 'application/json' } }) });
        const ref = { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        expect(await harness.createActivePluginCollectionClientForContractRef({ ref, accountLifetime: harness.accountLifetime }))
            .toEqual({ status: 'rejected', code: 'collection_update_required' });
    });

    it('does not let a consumer select an undeclared collection index', async () => {
        const harness = await loadClient();
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.query({
            indexId: 'unadmitted-index',
            order: 'asc',
        })).resolves.toEqual({
            status: 'rejected',
            code: 'collection_query_invalid',
        });
        expect(harness.transport).not.toHaveBeenCalled();
    });

    it('fails closed when the current server no longer admits the bound writer contract', async () => {
        const harness = await loadClient({
            responseForDataPath: () => new Response(JSON.stringify({
                error: 'collection_writer_contract_unavailable',
            }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.mutate([{
            kind: 'delete',
            rowId: 'channel-1',
            expectedRevision: 4,
        }])).resolves.toEqual({
            status: 'unavailable',
            reason: 'writer-contract-unavailable',
        });
    });

    it('does not materialize a response that completed after Account scope retirement', async () => {
        const harness = await loadClient({
            retireDuringDataRequest: true,
            responseForDataPath: () => new Response(JSON.stringify({
                absenceEpoch: 0,
                row: {
                    rowId: 'channel-1',
                    revision: 1,
                    content: { t: 'plain', v: {} },
                    projection: { status: 'enabled', title: 'Ops channel' },
                },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.get('channel-1')).resolves.toEqual({
            status: 'unavailable',
            reason: 'account-scope-changed',
        });
    });

    it.each(['plain', 'e2ee'] as const)('preserves exact issued mutation settlement after retirement on %s Accounts', async (mode) => {
        const harness = await loadClient({
            ...(mode === 'e2ee' ? { credentials: e2eeCredentials, currentness: e2eeCurrentness } : {}),
            // Existing E2EE rows acquire their resource key before issuing the mutation.
            retireDuringDataRequest: '/v1/plugins/data/mutate',
        });
        await expect(harness.createActivePluginCollectionClient({ contract }).mutate([{
            kind: 'put',
            expectedRevision: 1,
            value: { id: 'channel-1', status: 'enabled', title: 'Changed title' },
        }])).resolves.toEqual({
            status: 'updated',
            results: [{ rowId: 'channel-1', revision: 2, deleted: false }],
            changeCursor: 19,
        });
    });

    it('does not issue a prepared mutation after caller cancellation', async () => {
        const harness = await loadClient();
        const cancellation = new AbortController();
        const options = { signal: cancellation.signal };
        const prepared = await harness.prepareCollectionOperation(options);
        if (prepared.status !== 'ready') throw new Error('Expected an admitted Account operation');
        try {
            cancellation.abort();
            await expect(harness.requestCollectionOperation({
                operation: prepared.operation, path: '/v1/plugins/data/mutate', kind: 'mutation', body: {}, options,
            })).resolves.toEqual({ status: 'unavailable', reason: 'operation-cancelled' });
            expect(harness.transport.mock.calls.some(([path]) => path === '/v1/plugins/data/mutate')).toBe(false);
        } finally {
            await prepared.operation.release();
        }
    });

    it.each(['mutate', 'forget'] as const)('preserves a confirmed server rollback for Collection %s', async (operation) => {
        const harness = await loadClient({
            responseForDataPath: () => new Response(JSON.stringify({
                error: 'database_transaction_conflict_exhausted', statusCode: 503,
            }), { status: 503 }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });
        const result = operation === 'forget'
            ? collection.forget('channel-1', 1)
            : collection.mutate([{ kind: 'delete', rowId: 'channel-1', expectedRevision: 1 }]);

        await expect(result).resolves.toEqual({ status: 'rejected', code: 'database_transaction_conflict_exhausted' });
    });

    it.each([
        { status: 500, data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } },
        { status: 503, data: { error: 'database_transaction_conflict_exhausted' } },
        { status: 503, data: { error: 'database_connection_unavailable', statusCode: 503 } },
    ])('keeps an unconfirmed server mutation failure unknown ($status/$data.error)', async (response) => {
        const harness = await loadClient({
            responseForDataPath: () => new Response(JSON.stringify(response.data), { status: response.status }),
        });

        await expect(harness.createActivePluginCollectionClient({ contract }).mutate([{
            kind: 'delete', rowId: 'channel-1', expectedRevision: 1,
        }])).resolves.toEqual({ status: 'unavailable', reason: 'mutation-outcome-unknown' });
    });

    it.each(['lost', 'malformed', 'http-error'] as const)('reports an issued mutation with %s acknowledgement as outcome unknown', async (settlement) => {
        const harness = await loadClient({
            responseForDataPath: () => {
                if (settlement === 'lost') throw new Error('Response lost after commit');
                return new Response(JSON.stringify({}), { status: settlement === 'http-error' ? 500 : 200 });
            },
        });
        await expect(harness.createActivePluginCollectionClient({ contract }).mutate([{
            kind: 'delete', rowId: 'channel-1', expectedRevision: 1,
        }])).resolves.toEqual({ status: 'unavailable', reason: 'mutation-outcome-unknown' });
    });


    it('does not materialize a response after the active server generation advances', async () => {
        const harness = await loadClient({
            advanceServerGenerationDuringDataRequest: true,
            responseForDataPath: () => new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });

        await expect(collection.get('channel-1')).resolves.toEqual({
            status: 'unavailable',
            reason: 'server-generation-changed',
        });
    });

    it('shares the AccountChange wakeup, retires it with Account scope, and fails closed before V2 requests', async () => {
        const harness = await loadClient({ serverProtocolVersion: 2 });
        const collection = harness.createActivePluginCollectionClient({ contract });
        const invalidated = vi.fn();
        const watch = collection.watch(invalidated);
        expect(watch.status).toBe('watching');
        if (watch.status !== 'watching') throw new Error('Expected active collection watch');

        await expect(collection.get('channel-1')).resolves.toEqual({
            status: 'unavailable',
            reason: 'server-protocol-too-old',
        });
        expect(harness.transport).not.toHaveBeenCalled();

        harness.publishActivePluginCollectionChanges([{
            cursor: 18,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.channels/data-collection/channel-state',
            changedAt: 18,
            hint: {
                pluginDomain: 'dataCollection',
                pluginId: 'example.channels',
                collectionId: 'channel-state',
                contractDigest: contract.contractDigest,
                revision: 4,
                rowIds: ['channel-1'],
            },
        }]);
        expect(invalidated).toHaveBeenCalledTimes(1);
        harness.retireScope();
        harness.publishActivePluginCollectionChanges([{
            cursor: 19,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.channels/data-collection/channel-state',
            changedAt: 19,
            hint: {
                pluginDomain: 'dataCollection',
                pluginId: 'example.channels',
                collectionId: 'channel-state',
                contractDigest: contract.contractDigest,
                revision: 5,
                full: true,
            },
        }]);
        expect(invalidated).toHaveBeenCalledTimes(1);
        watch.dispose();
    });
    it('reports the deployment-effective Collection limits a plugin UI must plan against', async () => {
        const harness = await loadClient();
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({
            serverId: 'server-a',
            snapshot: {
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: {
                        pluginDataCollections: {
                            maxRowEncodedBytes: 256 * 1024,
                            maxBatchBytes: 4 * 1024 * 1024,
                            maxBatchRows: 40,
                            maxAccountRows: 5_000,
                            maxAccountBytes: 64 * 1024 * 1024,
                        },
                    },
                }),
            },
        });

        await expect(harness.createActivePluginCollectionClient({ contract }).limits()).resolves.toEqual({
            status: 'ready',
            limits: {
                maxRowEncodedBytes: 256 * 1024,
                maxRows: 5_000,
                maxCollectionEncodedBytes: 64 * 1024 * 1024,
                maxBatchBytes: 4 * 1024 * 1024,
                maxBatchRows: 40,
                maxAccountRows: 5_000,
                maxAccountBytes: 64 * 1024 * 1024,
                basis: 'deployment',
            },
        });
        expect(harness.transport).not.toHaveBeenCalled();
    });

    it('narrows the deployment Collection limits by the admitted contract quota', async () => {
        const harness = await loadClient();
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({
            serverId: 'server-a',
            snapshot: {
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: {
                        pluginDataCollections: {
                            maxRowEncodedBytes: 256 * 1024,
                            maxBatchBytes: 4 * 1024 * 1024,
                            maxBatchRows: 40,
                            maxAccountRows: 5_000,
                            maxAccountBytes: 64 * 1024 * 1024,
                        },
                    },
                }),
            },
        });

        await expect(harness.createActivePluginCollectionClient({
            contract: quotaContract,
        }).limits()).resolves.toEqual({
            status: 'ready',
            limits: {
                maxRowEncodedBytes: 32 * 1024,
                maxRows: 250,
                maxCollectionEncodedBytes: 64 * 1024 * 1024,
                maxBatchBytes: 4 * 1024 * 1024,
                maxBatchRows: 40,
                maxAccountRows: 5_000,
                maxAccountBytes: 64 * 1024 * 1024,
                basis: 'deployment',
            },
        });
    });

    it('falls back to the shipped deployment policy when no capability is published', async () => {
        const harness = await loadClient();

        await expect(harness.createActivePluginCollectionClient({ contract }).limits()).resolves.toEqual({
            status: 'ready',
            limits: {
                ...PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
                maxRows: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountRows,
                maxCollectionEncodedBytes: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountBytes,
                basis: 'default',
            },
        });
    });

    it('reports the Collection limits unavailable once the captured Account scope retires', async () => {
        const harness = await loadClient();
        const collection = harness.createActivePluginCollectionClient({ contract });
        harness.retireScope();

        await expect(collection.limits()).resolves.toEqual({
            status: 'unavailable',
            reason: 'account-scope-changed',
        });
    });

    it('measures a candidate batch through the same sealed request the mutation sends', async () => {
        const harness = await loadClient({
            currentness: e2eeCurrentness,
            credentials: e2eeCredentials,
            responseForDataPath: (path) => path === '/v1/plugins/data/get'
                ? new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                    status: 'updated',
                    results: [
                        { rowId: 'channel-1', revision: 1, deleted: false },
                        { rowId: 'channel-2', revision: 1, deleted: false },
                    ],
                    changeCursor: 21,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });
        const collection = harness.createActivePluginCollectionClient({ contract });
        const operations = [
            {
                kind: 'put' as const,
                expectedRevision: 'absent' as const,
                value: {
                    id: 'channel-1',
                    status: 'enabled' as const,
                    title: 'First',
                    privateNote: 'a'.repeat(8),
                },
            },
            {
                kind: 'put' as const,
                expectedRevision: 'absent' as const,
                value: {
                    id: 'channel-2',
                    status: 'enabled' as const,
                    title: 'Second',
                    privateNote: 'b'.repeat(250),
                },
            },
        ];

        const measured = await collection.measureBatch(operations);
        await collection.mutate(operations);

        expect(measured.status).toBe('ready');
        if (measured.status !== 'ready') return;
        expect(measured.measurement.operationEncodedBytes).toHaveLength(2);
        // The second row's private payload is far larger, and only a real seal
        // of the real E2EE envelope can show that on the wire.
        expect(measured.measurement.operationEncodedBytes[1]!).toBeGreaterThan(
            measured.measurement.operationEncodedBytes[0]! + 240,
        );
        const mutationCall = harness.transport.mock.calls.find(([path]) => path === '/v1/plugins/data/mutate');
        const sentRequest = PluginCollectionMutationRequestV1Schema.parse(
            JSON.parse(String(mutationCall?.[1]?.body)),
        );
        expect(
            measured.measurement.overheadEncodedBytes
            + measured.measurement.operationEncodedBytes.reduce((total, bytes) => total + bytes, 0)
            - 1,
        ).toBe(measurePluginCollectionMutationRequestEncodedBytesV1(sentRequest));
    });

    it('measures more candidate operations than one atomic batch may carry', async () => {
        const harness = await loadClient({
            currentness: e2eeCurrentness,
            credentials: e2eeCredentials,
            responseForDataPath: (path) => {
                if (path === '/v1/plugins/data/get') {
                    return new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error('Measuring a candidate batch must not issue a mutation');
            },
        });
        const operations = Array.from({ length: 256 }, (_, index) => ({
            kind: 'put' as const,
            expectedRevision: 'absent' as const,
            value: {
                id: `channel-${String(index).padStart(3, '0')}`,
                status: 'enabled' as const,
                title: `Channel ${index}`,
                privateNote: 'n'.repeat(120),
            },
        }));

        const measured = await harness.createActivePluginCollectionClient({ contract })
            .measureBatch(operations);

        expect(measured.status).toBe('ready');
        if (measured.status !== 'ready') return;
        expect(measured.measurement.operationEncodedBytes).toHaveLength(256);
        expect(measured.measurement.operationEncodedBytes.every((bytes) => bytes > 0)).toBe(true);
        expect(measured.measurement.overheadEncodedBytes).toBeGreaterThan(0);
        expect(harness.transport.mock.calls.some(([path]) => path === '/v1/plugins/data/mutate')).toBe(false);
    });

    it('rejects measuring a batch the collection contract cannot encode', async () => {
        const harness = await loadClient();

        await expect(harness.createActivePluginCollectionClient({ contract }).measureBatch([{
            kind: 'put',
            expectedRevision: 'absent',
            value: { id: 'channel-1', status: 'unknown', title: 'Invalid status' },
        } as never])).resolves.toEqual({
            status: 'rejected',
            code: 'collection_mutation_invalid',
        });
    });
    it.each(['plain', 'e2ee'] as const)('rejects oversize private envelopes without a write in %s mode', async (mode) => {
        const harness = await loadClient(mode === 'plain' ? {} : {
            currentness: e2eeCurrentness, credentials: e2eeCredentials,
        });
        const maximum = PLUGIN_COLLECTION_LIMITS_V1.maximumPrivateEnvelopeEncodedBytes;
        const largeContract = { ...contract, schema: { ...contract.schema,
            properties: { ...contract.schema.properties, privateNote: { type: 'string' as const } },
        } };
        const client = harness.createActivePluginCollectionClient({ contract: largeContract });
        const operations = [{ kind: 'put' as const, expectedRevision: 1,
            value: { id: 'oversize', status: 'enabled', title: 'Large', privateNote: 'é'.repeat(maximum / 2) } }];
        const expected = { status: 'rejected', code: 'collection_quota_incompatible',
            quotaIncompatibility: { dimension: 'maxRowEncodedBytes', effectiveMaximum: maximum } };
        await expect(client.measureBatch(operations)).resolves.toEqual(expected);
        await expect(client.mutate(operations)).resolves.toEqual(expected);
        expect(harness.transport.mock.calls.some(([path]) => path === '/v1/plugins/data/mutate')).toBe(false);
    });

    it('carries the server quota incompatibility a batch planner must react to', async () => {
        const harness = await loadClient({
            responseForDataPath: (path) => path === '/v1/plugins/data/get'
                ? new Response(JSON.stringify({ row: null, absenceEpoch: 0 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
                : new Response(JSON.stringify({
                error: 'collection_quota_incompatible',
                dimension: 'maxBatchBytes',
                effectiveMaximum: 4 * 1024 * 1024,
            }), { status: 413, headers: { 'Content-Type': 'application/json' } }),
        });

        await expect(harness.createActivePluginCollectionClient({ contract }).mutate([{
            kind: 'put',
            expectedRevision: 'absent',
            value: { id: 'channel-1', status: 'enabled', title: 'Too large for one batch' },
        }])).resolves.toEqual({
            status: 'rejected',
            code: 'collection_quota_incompatible',
            quotaIncompatibility: {
                dimension: 'maxBatchBytes',
                effectiveMaximum: 4 * 1024 * 1024,
            },
        });
    });

    /**
     * Protocol admits strict JSON iteratively and deliberately carries no depth
     * quota, while this client still hands the body to the runtime's recursive
     * `JSON.stringify`. Where that serializer refuses a value, the request can
     * never succeed, so reporting it as `transport-unavailable` tells the caller
     * to retry a permanently failing write. The daemon host classifies the same
     * refusal as an invalid value, and the two realms must not disagree.
     *
     * The fixture is cyclic rather than deep on purpose. Only a recursive
     * serializer refuses a deep body, and the engine this suite runs on is
     * iterative — Node 26 serialized 1,000,000 nesting levels without
     * complaint — so a deep fixture would quietly turn this into a test that
     * cannot fail. A cycle is the one input every shipped engine refuses.
     */
    it('reports a body the runtime cannot serialize as a permanent failure, not a transport outage', async () => {
        const harness = await loadClient();
        const prepared = await harness.prepareCollectionOperation(undefined);
        if (prepared.status !== 'ready') throw new Error('Expected a prepared Account Data operation');

        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;

        try {
            await expect(harness.requestCollectionOperation({
                operation: prepared.operation,
                path: '/v1/plugins/data/mutate',
                body: cyclic,
            })).resolves.toEqual({
                status: 'unavailable',
                reason: 'request-not-serializable',
            });
            expect(harness.transport).not.toHaveBeenCalledWith(
                '/v1/plugins/data/mutate',
                expect.anything(),
            );
        } finally {
            await prepared.operation.release();
        }
    });
});
