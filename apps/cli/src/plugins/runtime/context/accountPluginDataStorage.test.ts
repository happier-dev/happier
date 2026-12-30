import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createExternalActionContinuationCipherV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ExternalActionRequestEnvelopeV2 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readRequestPluginCollectionQuery, retainApprovedAskPluginData, retainRequestPluginCollectionQuery } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol/v1';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { databaseConnections } from '../../../../../../packages/plugins/database-workbench/src/connectionRecords.js';
import { PLUGIN_MANIFEST as workbenchManifest } from '@happier-dev/plugins-database-workbench/manifest';
import { PLUGIN_MANIFEST as telemetryManifest } from '../../../../../../packages/plugins/telemetry/src/manifest.js';
import { listSavedCatalogue } from '../../../../../../packages/plugins/database-workbench/src/savedCatalogue.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../../../../../../packages/plugins/telemetry/src/exceptions/issueRecord.js';
import { scanTelemetryExceptions } from '../../../../../../packages/plugins/telemetry/src/exceptions/source.js';
import { instance, record } from '../../../../../../packages/plugins/telemetry/src/testing/exceptionSourceFixture.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { PLUGIN_COLLECTION_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import {
    PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
    PluginAvailabilityCollectionWritersClaimBatchInputV1Schema,
} from '@happier-dev/protocol/plugins/availability/actions';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1,
    createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequestPluginChangesV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import * as collectionCodec from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PluginCollectionQueryRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingActionIdsV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1, PluginCollectionSharingCommitKeysRequestV1Schema, PluginCollectionSharingGetRequestV1Schema, PluginCollectionSharingPutRequestV1Schema,
    type PluginCollectionSharingResourceV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import {
    FeaturesResponseSchema,
    PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
    PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
    PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
    PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
    PluginCollectionMutationRequestV1Schema,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    derivePluginCollectionIdentityTagV1,
    measurePluginCollectionMutationRequestEncodedBytesV1,
    normalizePluginAccountCollectionContractV1,
    openPluginAccountStoragePrivatePayloadV1,
    openPluginCollectionPrivatePayloadV1,
    sealPluginCollectionPrivatePayloadV1,
    PluginAccountStorageMutationRequestV1Schema,
    PluginManifestV2Schema,
    type AccountEncryptionCurrentnessResponse,
    type ParsedPluginManifestV2,
    type NormalizedPluginAccountCollectionContractV1,
    type PluginAccountCollectionContributionV1,
} from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import { logger } from '@/ui/logger';
import { runTracedExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';

import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import type { AccountKvTransaction } from '@happier-dev/plugin-sdk/storage';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';

import {
    createAccountPluginDataStorageHost,
    type AccountPluginDataHttpClient,
    type AccountPluginDataStorageHostDependencies,
    type PluginAccountCollectionWatchInvalidation,
} from './accountPluginDataStorage';
import { publishPluginAccountAvailabilityChanges, publishPluginAccountCollectionWatchInvalidation, publishPluginAccountKvChanges, readPluginAccountCollectionWatchInvalidations, retirePluginAccountCollectionWatchScope } from './pluginAccountSettingsChangeBroker';

const PLUGIN_ID = 'example.tasks';
const COLLECTION_ID = 'tasks';
const ACCOUNT_SCOPE_KEY = 'account-scope-plugin-data-storage';
const collectionDefinition = {
    id: COLLECTION_ID,
    schemaVersion: 1,
    schema: {
        type: 'object',
        properties: {
            id: { type: 'string', maxLength: 256 },
            status: { type: 'string', enum: ['open', 'closed'] },
            privateNote: { type: 'string', maxLength: 256 },
        },
        required: ['id', 'status', 'privateNote'],
        additionalProperties: false,
    },
    rowIdField: 'id',
    serverReadable: ['status'],
    indexes: [{
        id: 'by-status',
        fields: [{ field: 'status', direction: 'asc' as const }],
    }],
    uiQueries: [],
    relations: [],
    identityFields: [],
} satisfies PluginAccountCollectionDefinition;
const contribution = {
    ...collectionDefinition,
    migrations: [],
} satisfies PluginAccountCollectionContributionV1;
const admitted = normalizePluginAccountCollectionContractV1({
    pluginId: PLUGIN_ID,
    contribution,
});
/**
 * The same collection, declaring both addressable fields as mode-derived
 * identities. `identityFields` is the contract's single authority for which
 * derivation domains exist.
 */
const identityCollectionDefinition = {
    ...collectionDefinition,
    identityFields: ['id', 'status'],
} satisfies PluginAccountCollectionDefinition;
const identityAdmitted = normalizePluginAccountCollectionContractV1({
    pluginId: PLUGIN_ID,
    contribution: { ...identityCollectionDefinition, migrations: [] },
});
/** Only the row-id field is mode-derived; `status` stays an ordinary index. */
const rowIdOnlyIdentityDefinition = {
    ...collectionDefinition,
    identityFields: ['id'],
} satisfies PluginAccountCollectionDefinition;
const rowIdOnlyIdentityAdmitted = normalizePluginAccountCollectionContractV1({
    pluginId: PLUGIN_ID,
    contribution: { ...rowIdOnlyIdentityDefinition, migrations: [] },
});
const plainCredentials = { token: 'plain-token', encryption: null } satisfies StoredCredentials;
const encryptedMachineKey = new Uint8Array(32).fill(7);
const encryptedCredentials = {
    token: 'encrypted-token',
    encryption: {
        type: 'dataKey' as const,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(encryptedMachineKey).publicKey,
        machineKey: encryptedMachineKey,
    },
} satisfies StoredCredentials;

function currentnessFor(credentials: StoredCredentials) {
    if (!credentials.encryption) {
        return {
            mode: 'plain' as const,
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
        };
    }
    if (credentials.encryption.type === 'rotatedContent') throw new Error('Provide the rotated Home currentness in the fixture');
    const material = credentials.encryption.type === 'legacy'
        ? { type: 'legacy' as const, secret: credentials.encryption.secret }
        : { type: 'dataKey' as const, machineKey: credentials.encryption.machineKey };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee',
        material,
        ...(credentials.encryption.type === 'dataKey'
            ? { dataKeyPublicKey: credentials.encryption.publicKey }
            : {}),
    });
    return {
        mode: 'e2ee' as const,
        version: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            snapshot.contentPublicKeyFingerprint,
        ),
        updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'available' as const },
    };
}

type HttpCall = Readonly<{ url: string; body: unknown }>;

/**
 * This is the real Account-row HTTP boundary, not a substitute for Account-KV
 * logic: it retains one opaque row and performs only the server-owned row CAS.
 * The bound SDK owner must enforce the public per-key versions above it.
 */
function createAccountKvWireStore(initialRow?: unknown) {
    let revision: number | 'absent' = initialRow === undefined ? 'absent' : 0;
    let content: unknown = initialRow === undefined
        ? null
        : { t: 'plain' as const, v: initialRow };

    return Object.freeze({
        async get(): Promise<Readonly<{ status: number; data: unknown }>> {
            if (revision === 'absent') return { status: 200, data: { status: 'absent' } };
            if (content === null) return { status: 200, data: { status: 'deleted', revision } };
            return { status: 200, data: { status: 'present', revision, content } };
        },
        async post(_url: string, body: string): Promise<Readonly<{ status: number; data: unknown }>> {
            const request = PluginAccountStorageMutationRequestV1Schema.parse(JSON.parse(body));
            if (request.expectedRevision !== revision) {
                return {
                    status: 200,
                    data: { status: 'conflict', revision: revision === 'absent' ? 0 : revision },
                };
            }
            revision = revision === 'absent' ? 0 : revision + 1;
            content = request.content;
            return { status: 200, data: { status: 'updated', revision } };
        },
    });
}

function bindHost(params: Readonly<{
    pluginId?: string;
    contracts?: readonly NormalizedPluginAccountCollectionContractV1[];
    credentials?: StoredCredentials;
    get?: (url: string, config: Readonly<Record<string, unknown>>) => Promise<Readonly<{ status: number; data: unknown }>>;
    post: (url: string, body: string, config: Readonly<Record<string, unknown>>) => Promise<Readonly<{ status: number; data: unknown }>>;
    currentness?: (credentials: StoredCredentials) => AccountEncryptionCurrentnessResponse;
    isCurrentAccount?: () => boolean;
    readTransportIdentity?: () => object | null;
    isAccountChangesCurrent?: () => boolean;
    subscribeChanges?: (
        subscription: Readonly<{
            accountScopeKey: string;
            pluginId: string;
            collectionId: string;
            contractDigest: string;
            startingCursor?: number;
        }>,
        listener: (hint: PluginAccountCollectionWatchInvalidation) => void,
    ) => () => void;
    randomBytes?: (length: number) => Uint8Array;
    resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
    signal?: AbortSignal;
    isOccurrenceCurrent?: () => boolean | Promise<boolean>;
}>) {
    // Keep the test boundary forward-compatible while the host consumes this
    // optional daemon-cached capability. The production dependency remains
    // typed at its canonical host owner.
    const featureSnapshotDependency: Record<string, unknown> = params.resolveServerFeaturesSnapshot
        ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
        : {};
    const host = createAccountPluginDataStorageHost({
        contracts: params.contracts ?? [admitted],
        readCredentials: async () => params.credentials ?? plainCredentials,
        isCurrentAccount: params.isCurrentAccount ?? (() => true),
        resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
        resolveBaseUrl: () => 'https://data.example.test',
        readTransportIdentity: params.readTransportIdentity,
        isAccountChangesCurrent: params.isAccountChangesCurrent,
        resolveAccountEncryptionCurrentness: async (credentials) => (
            params.currentness?.(credentials) ?? currentnessFor(credentials)
        ),
        http: {
            get: async (url, config) => params.get
                ? await params.get(url, config)
                : url.endsWith('/v1/plugins/data/get')
                    ? { status: 200, data: { row: null, absenceEpoch: 0 } }
                    : { status: 200, data: { mode: params.credentials?.encryption ? 'e2ee' : 'plain', updatedAt: 1 } },
            post: async (url, body, config) => url.endsWith('/v1/plugins/data/get')
                ? params.get
                    ? await params.get(url, config)
                    : { status: 200, data: { row: null, absenceEpoch: 0 } }
                : await params.post(url, body, config),
        },
        ...featureSnapshotDependency,
        ...(params.subscribeChanges ? { subscribeChanges: params.subscribeChanges } : {}),
        ...(params.randomBytes ? { randomBytes: params.randomBytes } : {}),
    });
    const controller = new AbortController();
    const account = host.bind({
        pluginId: params.pluginId ?? PLUGIN_ID,
        occurrenceId: '1',
        signal: params.signal ?? controller.signal,
        isOccurrenceCurrent: params.isOccurrenceCurrent ?? (() => true),
    });
    if (!account) throw new Error('Expected Account Data host binding');
    return account;
}

describe('Account plugin Data storage host', () => {
    it('preserves authenticated key-copy authorship when reading encrypted delivery rows', async () => {
        const { createResourceDataKey } = await import('@/api/encryption/resourceDataKey');
        const accountId = 'delivery-account';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
        const credentials = { token, encryption: { ...encryptedCredentials.encryption, contentRoot: new Uint8Array(32).fill(8) } };
        const pluginId = CONVERSATION_CORE_PLUGIN_ID_V1;
        const definition = { ...collectionDefinition, id: CHANNEL_DELIVERIES_COLLECTION_ID };
        const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution: { ...definition, migrations: [] } });
        const rows = await Promise.all((['self', 'legacy'] as const).map(async suite => {
            const key = await createResourceDataKey({ credentials, mode: 'e2ee', suite, purpose: 'collection' });
            if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Collection key');
            const encoded = collectionCodec.encodePluginCollectionLogicalValueV1({
                contract, isValidLogicalValue: compilePluginJsonSchema(contract.schema),
                value: { id: suite, status: 'open', privateNote: 'retained' },
                encryptionMode: 'e2ee', material: null, writePolicy: null,
                resourceDataKey: key.dataKey, ownerAccountId: accountId, randomBytes: tweetnacl.randomBytes,
            });
            if (encoded.status !== 'encoded') throw new Error('Expected an encrypted Collection row');
            return { rowId: encoded.rowId, content: encoded.content, projection: encoded.projection,
                revision: 1, encryptedDataKey: key.dataEncryptionKey };
        }));
        const collection = bindHost({
            pluginId, contracts: [contract], credentials,
            post: async (_url, body) => {
                const request = JSON.parse(body) as { rowId?: string };
                const data = request.rowId === undefined ? { rows, changeCursor: 1 }
                    : { row: rows.find(row => row.rowId === request.rowId) ?? null, absenceEpoch: 0 };
                return { status: 200, data };
            },
            get: async () => ({ status: 200, data: { row: rows[1], absenceEpoch: 0 } }),
        }).collection(definition);
        const result = await collection.query({ index: 'by-status', prefix: ['open'], order: 'asc' });
        expect(result.rows).toHaveLength(2);
        expect(result.rows[0]).not.toHaveProperty('keyCopyNotAccountMade');
        expect(result.rows[1]).toMatchObject({ keyCopyNotAccountMade: true, value: { privateNote: 'retained' } });
        await expect(collection.get('legacy')).resolves.toMatchObject({
            keyCopyNotAccountMade: true, value: { privateNote: 'retained' },
        });
    });
    it('preserves a terminal Collection update refusal with a Machine recovery step', async () => {
        const account = bindHost({
            get: async url => url.endsWith('/v1/plugins/data/get')
                ? { status: 409, data: { error: 'collection_update_required' } }
                : { status: 200, data: { mode: 'plain', updatedAt: 1 } },
            post: async () => { throw new Error('Expected a Collection read'); },
        });
        await expect(account.collection(collectionDefinition).get('retained')).rejects.toMatchObject({
            code: 'collection_update_required',
            retryable: false,
            message: expect.stringContaining('Update Happier on this Machine'),
        });
    });

    it.each([plainCredentials, encryptedCredentials, {
        token: 'rotated-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9), recoveryLocator: new Uint8Array(32).fill(10),
            legacyContentKey: encryptedMachineKey },
    }] satisfies StoredCredentials[])('reads stored union rows with branch-local schemas on $token', async credentials => {
        const definition = {
            ...collectionDefinition,
            schema: {
                ...collectionDefinition.schema,
                properties: { ...collectionDefinition.schema.properties, privateNote: {} },
                oneOf: [
                    { properties: { status: { const: 'open' }, privateNote: { type: 'string' } } },
                    { properties: { status: { const: 'closed' }, privateNote: { type: 'string' } } },
                ],
            },
        } satisfies PluginAccountCollectionDefinition;
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID,
            contribution: { ...definition, migrations: [] } });
        const value = { id: 'retained-union', status: 'closed', privateNote: 'retained' };
        const encoded = collectionCodec.encodePluginCollectionLogicalValueV1({
            contract, isValidLogicalValue: compilePluginJsonSchema(contract.schema), value,
            encryptionMode: credentials.encryption ? 'e2ee' : 'plain',
            material: credentials.encryption ? { type: 'dataKey', machineKey: encryptedMachineKey } : null,
            writePolicy: credentials.encryption ? admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) : null,
            randomBytes: length => new Uint8Array(length).fill(3),
        });
        if (encoded.status !== 'encoded') throw new Error('Expected the real Collection writer to accept the stored row');
        const row = { rowId: encoded.rowId, revision: 1, content: encoded.content, projection: encoded.projection };
        // Only authenticated HTTP is replaced. The producer, wire admission,
        // encryption codec and stored-read schema all remain real.
        const account = bindHost({ contracts: [contract], credentials,
            currentness: () => currentnessFor(credentials.encryption ? encryptedCredentials : plainCredentials),
            get: async () => ({ status: 200, data: { row, absenceEpoch: 0 } }),
            post: async () => ({ status: 200, data: { rows: [row], changeCursor: 1 } }),
        });
        const collection = account.collection(definition);
        await expect(collection.get(row.rowId)).resolves.toMatchObject({ value });
        await expect(collection.query({ index: 'by-status', prefix: ['closed'], order: 'asc' }))
            .resolves.toMatchObject({ rows: [{ value }] });
    });

    it('reads physical collection presence without binding, claiming writers, or loading migration modules', async () => {
        const calls: string[] = [];
        const host = createAccountPluginDataStorageHost({
            contracts: [], readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveReleaseLessDeclaration: () => { throw new Error('Presence must not claim a writer'); },
            resolveReleaseLessCollectionMigrations: async () => { throw new Error('Presence must not evaluate plugin modules'); },
            http: { get: async () => { throw new Error('Unexpected GET'); },
                post: async (url) => { calls.push(url); return { status: 200, data: {
                    collections: [{ pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, present: false }], changeCursor: 17,
                } }; },
            },
        });
        const result = await host.readCollectionPresence({ collections: [{ pluginId: PLUGIN_ID, collectionId: COLLECTION_ID }] }, {
            pluginId: PLUGIN_ID, occurrenceId: '1', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        });
        expect(result).toEqual({ collections: [{ pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, present: false }], changeCursor: 17, accountScopeKey: ACCOUNT_SCOPE_KEY });
        expect(calls).toEqual(['https://data.example.test/v1/plugins/data/presence']);
    });
    describe('authenticated encryption identity admission', () => {
        function createHost(initialCredentials: StoredCredentials = plainCredentials,
            contracts: readonly NormalizedPluginAccountCollectionContractV1[] = [admitted]) {
            let credentials: StoredCredentials = initialCredentials;
            let baseUrl = 'https://data.example.test';
            const post = vi.fn(async (url: string) => ({ status: 200, data: url.endsWith('/query')
                ? { rows: [], changeCursor: 17 }
                : { row: null, absenceEpoch: 0 } }));
            const host = createAccountPluginDataStorageHost({
                contracts, readCredentials: async () => credentials,
                isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
                resolveBaseUrl: () => baseUrl,
                // Only the HTTP boundaries are substituted: currentness parsing,
                // credential/material admission and the bound Data owner are real.
                http: { get: async () => ({ status: 200, data: { status: 'absent' } }), post },
            });
            const bind = (signal = new AbortController().signal) => {
                const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal,
                    isOccurrenceCurrent: () => true });
                if (!account) throw new Error('Expected Account Data binding');
                return account;
            };
            return { bind, post, setCredentials: (next: StoredCredentials) => { credentials = next; },
                setBaseUrl: (next: string) => { baseUrl = next; } };
        }

        it('requires fresh authority for identityTag after a mode commit without a socket publication', async () => {
            const channel = await createRequesterCurrentnessSocketHarness();
            const accountId = 'data-identity-tag';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.authenticated`;
            const credentials = { ...plainCredentials, token };
            let serverFact: AccountEncryptionCurrentnessResponse = currentnessFor(credentials);
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: serverFact }));
            const observation = acquireRequesterAccountEncryptionCurrentness({
                accountId, token, serverBaseUrl: 'https://data.example.test',
            });
            try {
                await observation.read();
                const host = createHost(credentials, [identityAdmitted]);
                const collection = host.bind().collection(identityCollectionDefinition);
                const request = { field: 'id', components: ['scope', '42'] };
                await expect(collection.identityTag(request)).resolves.toBe(derivePluginCollectionIdentityTagV1({
                    accountEncryptionMode: 'plain', material: null, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                    ...request,
                }));
                // Home committed E2EE, but the admitted socket still holds Plain.
                // A locally returned identity tag has no later Data HTTP admission.
                serverFact = { ...currentnessFor(encryptedCredentials), version: 2, updatedAt: 2 };
                await expect(observation.read()).resolves.toMatchObject({ mode: 'plain' });
                const beforeTag = get.mock.calls.length;
                await expect(collection.identityTag(request)).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                expect(get.mock.calls.length - beforeTag).toBe(1);
                expect(host.post).not.toHaveBeenCalled();
                expect(channel.clients).toHaveLength(1);
            } finally {
                await observation.dispose();
                await channel.close();
                get.mockRestore();
            }
        });

        it('borrows the authenticated socket identity for repeated reads while final sealing stays fresh before a delayed push', async () => {
            const channel = await createRequesterCurrentnessSocketHarness();
            const accountId = 'data-reader';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.authenticated`;
            const credentials = { ...plainCredentials, token };
            let serverFact: AccountEncryptionCurrentnessResponse = currentnessFor(credentials);
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: serverFact }));
            const observation = acquireRequesterAccountEncryptionCurrentness({
                accountId, token, serverBaseUrl: 'https://data.example.test',
            });
            try {
                await observation.read();
                expect(get).toHaveBeenCalledTimes(1);
                const { bind, post } = createHost(credentials);
                const account = bind();
                const collection = account.collection(collectionDefinition);
                expect(await Promise.all([
                    collection.get('first'), collection.get('second'),
                    collection.query({ index: 'by-status', prefix: [], order: 'asc' }),
                    account.kv.get('cursor'),
                ])).toEqual([null, null, { rows: [], changeCursor: 17 }, null]);
                await expect(bind().collection(collectionDefinition).get('another-invocation')).resolves.toBeNull();
                expect(get).toHaveBeenCalledTimes(1);
                expect(post).toHaveBeenCalledTimes(4);
                expect(channel.clients).toHaveLength(1);

                // Home committed the new mode, but its socket publication has
                // deliberately not reached the reader. Final sealing must see it.
                serverFact = { ...currentnessFor(encryptedCredentials), version: 2, updatedAt: 2 };
                await expect(account.kv.set('cursor', { value: 'private' }, { expectedVersion: 'absent' })).rejects.toMatchObject({
                    code: 'plugin_account_storage_unavailable',
                });
                expect(get).toHaveBeenCalledTimes(2);
                expect(post).toHaveBeenCalledTimes(4);

                await channel.push(accountId, serverFact);
                await expect(collection.get('after-push')).rejects.toMatchObject({
                    code: 'plugin_account_storage_unavailable',
                });
                expect(get).toHaveBeenCalledTimes(2);
                expect(post).toHaveBeenCalledTimes(4);
            } finally {
                await observation.dispose();
                await channel.close();
                get.mockRestore();
            }
        });

        it.each(['credential', 'Home', 'retired holder'] as const)('requires its own fresh admission after a different %s', async (changed) => {
            const channel = await createRequesterCurrentnessSocketHarness();
            const accountId = 'data-isolation';
            const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
            const credentials = { ...plainCredentials, token: `header.${payload}.authenticated` };
            const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: currentnessFor(credentials) });
            const observation = acquireRequesterAccountEncryptionCurrentness({
                accountId, token: credentials.token, serverBaseUrl: 'https://data.example.test',
            });
            try {
                await observation.read();
                const host = createHost(credentials);
                if (changed === 'credential') host.setCredentials({ ...credentials, token: `header.${payload}.unadmitted` });
                if (changed === 'Home') host.setBaseUrl('https://other.example.test');
                if (changed === 'retired holder') await observation.dispose();
                get.mockResolvedValue({ status: 401, data: { error: 'unauthorized' } });
                await expect(host.bind().collection(collectionDefinition).get('private')).rejects.toMatchObject({
                    code: 'plugin_account_storage_unavailable',
                });
                expect(get).toHaveBeenCalledTimes(2);
                expect(host.post).not.toHaveBeenCalled();
                expect(channel.clients).toHaveLength(1);
            } finally {
                await observation.dispose();
                await channel.close();
                get.mockRestore();
            }
        });

        it('cancels a Data reader without aborting its peer or the authenticated observation refresh', async () => {
            const channel = await createRequesterCurrentnessSocketHarness();
            const accountId = 'data-cancellation';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.authenticated`;
            const credentials = { ...plainCredentials, token };
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: currentnessFor(credentials) });
            const observation = acquireRequesterAccountEncryptionCurrentness({
                accountId, token, serverBaseUrl: 'https://data.example.test',
            });
            try {
                await observation.read();
                get.mockImplementation(async () => {
                    await gate;
                    return { status: 200, data: currentnessFor(credentials) };
                });
                await channel.push(accountId, null);
                const { bind, post } = createHost(credentials);
                const collection = bind().collection(collectionDefinition);
                const first = new AbortController();
                const cancelled = collection.get('first', { signal: first.signal }).catch((error: unknown) => error);
                const retained = collection.get('second');
                await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
                first.abort();
                expect(await cancelled).toMatchObject({ code: 'plugin_collection_cancelled' });
                expect(get.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
                release();
                await expect(retained).resolves.toBeNull();
                expect(get).toHaveBeenCalledTimes(2);
                expect(post).toHaveBeenCalledTimes(1);
            } finally {
                release();
                await observation.dispose();
                await channel.close();
                get.mockRestore();
            }
        });

        it('reads unheld identities freshly for every operation, retaining each Collection cursor and later freshness', async () => {
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            let currentness: AccountEncryptionCurrentnessResponse = currentnessFor(plainCredentials);
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
                await gate;
                return { status: 200, data: currentness };
            });
            try {
                const { bind, post } = createHost();
                const collection = bind().collection(collectionDefinition);
                const reads = [collection.get('first'), collection.get('second'),
                    collection.query({ index: 'by-status', prefix: [], order: 'asc' })];
                await vi.waitFor(() => expect(get).toHaveBeenCalled());
                release();
                expect(await Promise.all(reads)).toEqual([null, null, { rows: [], changeCursor: 17 }]);
                expect(get).toHaveBeenCalledTimes(3);
                expect(post).toHaveBeenCalledTimes(3);

                // A later operation must observe a mode change, not a settled fact.
                currentness = currentnessFor(encryptedCredentials);
                await expect(collection.get('later')).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                expect(get).toHaveBeenCalledTimes(4);
                expect(post).toHaveBeenCalledTimes(3);
            } finally { release(); get.mockRestore(); }
        });

        it.each(['invocation', 'credential', 'Home'] as const)('does not share a pending identity read across a distinct %s', async (changed) => {
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
                await gate;
                return { status: 200, data: currentnessFor(plainCredentials) };
            });
            try {
                const host = createHost();
                const first = host.bind();
                const pending = first.collection(collectionDefinition).get('first');
                await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
                if (changed === 'credential') host.setCredentials({ ...plainCredentials, token: 'different-credential' });
                if (changed === 'Home') host.setBaseUrl('https://other.example.test');
                const second = (changed === 'invocation' ? host.bind() : first).collection(collectionDefinition).get('second');
                await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
                release();
                await expect(Promise.all([pending, second])).resolves.toEqual([null, null]);
            } finally { release(); get.mockRestore(); }
        });

        it('cancels each unheld reader transport independently', async () => {
            let release!: () => void;
            let gate = new Promise<void>(resolve => { release = resolve; });
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
                await gate;
                return { status: 200, data: currentnessFor(plainCredentials) };
            });
            try {
                const { bind, post } = createHost();
                const collection = bind().collection(collectionDefinition);
                const first = new AbortController(), second = new AbortController();
                const cancelled = collection.get('first', { signal: first.signal }).catch((error: unknown) => error);
                const retained = collection.get('second', { signal: second.signal });
                await vi.waitFor(() => expect(get).toHaveBeenCalled());
                first.abort();
                expect(await cancelled).toMatchObject({ code: 'plugin_collection_cancelled' });
                expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
                expect(get.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
                release();
                await expect(retained).resolves.toBeNull();
                expect(get).toHaveBeenCalledTimes(2);
                expect(post).toHaveBeenCalledTimes(1);

                gate = new Promise<void>(resolve => { release = resolve; });
                const last = new AbortController();
                const fresh = collection.get('last', { signal: last.signal }).catch((error: unknown) => error);
                await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(3));
                last.abort();
                expect(await fresh).toMatchObject({ code: 'plugin_collection_cancelled' });
                expect(get.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
            } finally { release(); get.mockRestore(); }
        });

        it('does not retain a failed unheld identity read for the next operation', async () => {
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            let failed = true;
            const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
                await gate;
                if (failed) throw new Error('HTTP currentness unavailable');
                return { status: 200, data: currentnessFor(plainCredentials) };
            });
            try {
                const { bind, post } = createHost();
                const collection = bind().collection(collectionDefinition);
                const reads = [collection.get('first'), collection.get('second')].map(read => read.catch((error: unknown) => error));
                await vi.waitFor(() => expect(get).toHaveBeenCalled());
                release();
                for (const result of await Promise.all(reads)) expect(result).toMatchObject({ code: 'plugin_account_storage_unavailable' });
                expect(get).toHaveBeenCalledTimes(2);
                expect(post).not.toHaveBeenCalled();
                failed = false;
                await expect(collection.get('recovered')).resolves.toBeNull();
                expect(get).toHaveBeenCalledTimes(3);
            } finally { release(); get.mockRestore(); }
        });
    });

    it('keeps its real encryption preflight pending beyond the Connected Services deadline', async () => {
        vi.useFakeTimers();
        const get = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => new Promise((resolve, reject) => {
            const timeout = config?.timeout && config.timeout > 0
                ? setTimeout(() => reject(new Error('HTTP deadline elapsed')), config.timeout) : undefined;
            setTimeout(() => {
                clearTimeout(timeout);
                resolve({ status: 200, data: currentnessFor(plainCredentials) });
            }, 31_000);
        }));
        try {
            const host = createAccountPluginDataStorageHost({
                contracts: [admitted], readCredentials: async () => plainCredentials,
                isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
                resolveBaseUrl: () => 'https://data.example.test',
                http: {
                    get: async () => ({ status: 200, data: { status: 'absent' } }),
                    post: async () => { throw new Error('Read must not write'); },
                },
            });
            const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: 'occurrence',
                signal: new AbortController().signal, isOccurrenceCurrent: () => true });
            if (!account) throw new Error('Expected Account Data host binding');
            let settled = false;
            const pending = account.kv.get('cursor').catch((error: unknown) => error).finally(() => { settled = true; });
            await vi.advanceTimersByTimeAsync(30_001);
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(999);
            expect(await pending).toBeNull();
        } finally {
            get.mockRestore();
            vi.useRealTimers();
        }
    });

    it('accepts successful Account KV reads and writes after fifteen seconds', async () => {
        vi.useFakeTimers();
        try {
            const wire = createAccountKvWireStore();
            const delayed = (effect: () => Promise<Readonly<{ status: number; data: unknown }>>, config: Readonly<Record<string, unknown>>) => new Promise<Readonly<{ status: number; data: unknown }>>((resolve, reject) => {
                const timeout = typeof config.timeout === 'number' && config.timeout > 0
                    ? setTimeout(() => reject(new Error('HTTP deadline elapsed')), config.timeout) : undefined;
                setTimeout(() => { clearTimeout(timeout); void effect().then(resolve, reject); }, 16_000);
            });
            const account = bindHost({
                get: (_url, config) => delayed(() => wire.get(), config),
                post: (url, body, config) => delayed(() => wire.post(url, body), config),
            });
            const read = account.kv.get('cursor').catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(16_000);
            expect(await read).toBeNull();
            const write = account.kv.set('cursor', 'late-value', { expectedVersion: 'absent' }).catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(32_000);
            expect(await write).toEqual({ version: 0 });
        } finally { vi.useRealTimers(); }
    });
    it('prepares a readonly Collection declaration once across fresh invocation bindings while keeping authority local', async () => {
        let declarationReads = 0;
        let compilerSchemaReads = 0;
        const definition = Object.freeze({
            ...collectionDefinition,
            get schema() {
                declarationReads += 1;
                return collectionDefinition.schema;
            },
        });
        const contract = Object.freeze({
            ...admitted,
            get schema() {
                compilerSchemaReads += 1;
                return admitted.schema;
            },
        });
        const host = createAccountPluginDataStorageHost({
            contracts: [contract],
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async () => currentnessFor(plainCredentials),
            http: {
                get: async () => ({ status: 200, data: {} }),
                post: async () => ({ status: 200, data: { row: null, absenceEpoch: 0 } }),
            },
        });
        const firstController = new AbortController();
        const bind = (pluginId: string, controller: AbortController) => {
            const account = host.bind({
                pluginId,
                occurrenceId: '1',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
            });
            if (!account) throw new Error('Expected Account Data binding');
            return account;
        };
        const first = bind(PLUGIN_ID, firstController).collection(definition);
        // These reads measure schema admission/compilation work, not transport
        // calls: repeating it for each Action was the profiled daemon hotspot.
        const preparedReads = { declarationReads, compilerSchemaReads };
        expect(declarationReads).toBeGreaterThan(0);
        expect(compilerSchemaReads).toBe(1);
        firstController.abort();
        if (process.env.HAPPIER_RUN_DAEMON_STALL_BENCH === '1') {
            const started = performance.now();
            for (let invocation = 0; invocation < 100; invocation++) {
                bind(PLUGIN_ID, new AbortController()).collection(definition);
            }
            process.stdout.write(`DAEMON_STALL_COLLECTION_BIND ${JSON.stringify({
                invocations: 100,
                warmBindingsMs: performance.now() - started,
                additionalDeclarationReads: declarationReads - preparedReads.declarationReads,
                additionalCompilerSchemaReads: compilerSchemaReads - preparedReads.compilerSchemaReads,
            })}\n`);
        }
        const next = bind(PLUGIN_ID, new AbortController()).collection(definition);
        expect(next).not.toBe(first);
        expect({ declarationReads, compilerSchemaReads }).toEqual(preparedReads);
        await expect(first.get('task-1')).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
        await expect(next.get('task-1')).resolves.toBeNull();
        await expect(bind('example.other', new AbortController()).collection(definition).get('task-1'))
            .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
        await expect(bind(PLUGIN_ID, new AbortController()).collection({ ...collectionDefinition, schemaVersion: 2 }).get('task-1'))
            .rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
        await expect(next.put({ id: 'task-1', status: 'invalid', privateNote: 'note' }, { expectedRevision: 'absent' }))
            .rejects.toMatchObject({ code: 'plugin_collection_invalid_value' });
    });

    it('admits each logical row once when reading a Collection page', async () => {
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID, contribution });
        const rows = Array.from({ length: 50 }, (_, index) => ({
            rowId: `task-${index}`, revision: 1, projection: { status: 'open' },
            content: { t: 'plain', v: { privateNote: 'retained', retired: true } },
        }));
        const requests: unknown[] = [];
        const host = createAccountPluginDataStorageHost({
            contracts: [contract], readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async () => currentnessFor(plainCredentials),
            http: { get: async () => ({ status: 200, data: {} }),
                post: async (_url, body) => { requests.push(body); return { status: 200, data: { rows, changeCursor: 1 } }; } },
        });
        const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        if (!account) throw new Error('Expected Account Data binding');
        const collection = account.collection(collectionDefinition);
        const validate = compilePluginJsonSchema(contract.schema);
        // AJV publishes its error bag once per real validation. Observe that
        // external compiler boundary without replacing any validation logic.
        const descriptor = Object.getOwnPropertyDescriptor(validate, 'errors');
        let errors: unknown = Reflect.get(validate, 'errors');
        let admissions = 0;
        Object.defineProperty(validate, 'errors', { configurable: true,
            get: () => errors, set: (value: unknown) => { errors = value; admissions++; } });
        try {
            const prefixes = [['open'], ['closed']];
            const page = await collection.query({ index: 'by-status', prefixes, order: 'asc', limit: 50 });
            expect(requests.map(body => typeof body === 'string' ? JSON.parse(body) : body))
                .toEqual([expect.objectContaining({ indexId: 'by-status', prefixes })]);
            expect(page.rows).toHaveLength(rows.length);
            for (const row of page.rows) expect(row.value).toEqual({
                id: row.rowId, status: 'open', privateNote: 'retained',
            });
            expect(admissions).toBe(rows.length);
        } finally {
            if (descriptor) Object.defineProperty(validate, 'errors', descriptor);
            else Reflect.deleteProperty(validate, 'errors');
        }
    });

    it('returns the Home-selected writer reference with an admitted page', async () => {
        const reader = normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID, contribution });
        const writerContractRef = {
            pluginId: reader.pluginId, collectionId: reader.collectionId,
            schemaVersion: reader.schemaVersion + 1, contractDigest: 'a'.repeat(43),
        };
        const collection = bindHost({ credentials: plainCredentials,
            post: async (url, body) => {
                expect(url).toBe(`https://data.example.test${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`);
                const request = PluginCollectionQueryRequestV1Schema.parse(JSON.parse(body));
                expect(request.readerContext).toMatchObject({ schemaVersion: reader.schemaVersion, contractDigest: reader.contractDigest });
                return { status: 200, data: { rows: [], changeCursor: 1,
                    ...(request.includeWriterContractRef ? { writerContractRef } : {}),
                } };
            },
        }).collection(collectionDefinition);
        const request = { index: 'by-status', order: 'asc' } as const;
        expect(await collection.query(request)).toEqual({ rows: [], changeCursor: 1 });
        expect(await collection.query({ ...request, includeWriterContractRef: true }))
            .toEqual({ rows: [], changeCursor: 1, writerContractRef });
    });

    it.each([plainCredentials, encryptedCredentials])('keeps 1000-prefix Collection pages demand-exact and rejects retired authority on $token', async (credentials) => {
        const prefixes = [['open'], ...Array.from({ length: 999 }, (_, index) => [`unmatched-${index}`])];
        const content = credentials.encryption === null
            ? { t: 'plain' as const, v: { privateNote: 'selected page' } }
            : { t: 'encrypted' as const, c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                payload: { privateNote: 'selected page' },
                material: { type: 'dataKey', machineKey: encryptedMachineKey },
                randomBytes: length => new Uint8Array(length).fill(3),
            }) };
        let current = true;
        let gets = 0;
        const requests: unknown[] = [];
        const collection = bindHost({ credentials, isCurrentAccount: () => current,
            get: async () => { gets++; throw new Error('Query must not open row bodies individually'); },
            post: async (url, body) => {
                expect(url).toBe(`https://data.example.test${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`);
                requests.push(JSON.parse(body));
                return { status: 200, data: {
                    rows: Array.from({ length: 200 }, (_, index) => ({
                        rowId: `task-${(requests.length - 1) * 200 + index}`, revision: 1,
                        projection: { status: 'open' }, content,
                    })),
                    ...(requests.length < 5 ? { nextCursor: `page-${requests.length}` } : {}),
                    changeCursor: 10,
                } };
            },
        }).collection(collectionDefinition);
        let cursor: string | undefined;
        const rowIds = new Set<string>();
        for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
            const page = await collection.query({ index: 'by-status', prefixes, order: 'asc', limit: 200,
                ...(cursor ? { cursor } : {}) });
            expect(requests).toHaveLength(pageNumber + 1);
            expect(requests[pageNumber]).toMatchObject({ indexId: 'by-status', prefixes, order: 'asc', limit: 200,
                ...(cursor ? { cursor } : {}) });
            expect(page.rows).toHaveLength(200);
            for (const row of page.rows) {
                expect(row.value).toEqual({ id: row.rowId, status: 'open', privateNote: 'selected page' });
                rowIds.add(row.rowId);
            }
            expect(page.changeCursor).toBe(10);
            cursor = page.nextCursor;
        }
        expect(cursor).toBeUndefined();
        expect(rowIds.size).toBe(1000);
        expect(gets).toBe(0);
        current = false;
        await expect(collection.query({ index: 'by-status', prefixes, order: 'asc', limit: 200 }))
            .rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
        expect(requests).toHaveLength(5);
        expect(gets).toBe(0);
    });

    it.each([plainCredentials, encryptedCredentials])('validates stored Collection rows once per revision across invocation reads on $token', async (credentials) => {
        // Observation only: the real codec, stored-schema adapter and crypto run.
        const decode = vi.spyOn(collectionCodec, 'decodePluginCollectionLogicalRowV1');
        let revision = 3;
        let status = 'open';
        let scope = ACCOUNT_SCOPE_KEY;
        let wrongEnvelope = false;
        let current: StoredCredentials = credentials;
        const content = credentials.encryption === null
            ? { t: 'plain' as const, v: { privateNote: 'retained', retired: true } }
            : { t: 'encrypted' as const, c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                payload: { privateNote: 'retained', retired: true },
                material: { type: 'dataKey', machineKey: encryptedMachineKey },
                randomBytes: length => new Uint8Array(length).fill(3),
            }) };
        const post = vi.fn(async (url: string) => {
            const row = { rowId: 'task-retained', revision, content: wrongEnvelope
                ? (credentials.encryption === null ? { t: 'encrypted', c: 'invalid' } : { t: 'plain', v: {} })
                : content, projection: { status, retired: true } };
            return { status: 200, data: url.endsWith('/query')
                ? { rows: [row], changeCursor: 1 }
                : { row, absenceEpoch: 0 } };
        });
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => current,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => scope,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async (value) => currentnessFor(value),
            http: { get: async () => ({ status: 200, data: {} }), post },
        });
        const bind = () => {
            const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1',
                signal: new AbortController().signal, isOccurrenceCurrent: () => true });
            if (!account) throw new Error('Expected Account Data binding');
            return account.collection(collectionDefinition);
        };
        try {
            const first = await bind().get('task-retained');
            expect(first?.value).toEqual({ id: 'task-retained', status: 'open', privateNote: 'retained' });
            expect(decode).toHaveBeenCalledTimes(1);
            if (first) Reflect.set(first.value, 'privateNote', 'caller mutation');
            const queried = await bind().query({ index: 'by-status', prefix: ['open'], order: 'asc' });
            expect(queried.rows[0]?.value).toEqual({ id: 'task-retained', status: 'open', privateNote: 'retained' });
            expect(decode).toHaveBeenCalledTimes(1);
            expect(post).toHaveBeenCalledTimes(2); // Fresh authority and transport are not cached.
            scope = 'other-account-scope';
            await bind().get('task-retained');
            expect(decode).toHaveBeenCalledTimes(2);
            revision += 1;
            status = 'closed';
            expect((await bind().get('task-retained'))?.value.status).toBe('closed');
            expect(decode).toHaveBeenCalledTimes(3);
            wrongEnvelope = true;
            await expect(bind().get('task-retained')).rejects.toMatchObject({ code: 'plugin_collection_protocol_invalid' });
            wrongEnvelope = false;
            if (credentials.encryption) {
                const machineKey = new Uint8Array(32).fill(9);
                current = { token: credentials.token, encryption: { type: 'dataKey', machineKey,
                    publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
                // Revision equality never lets a retired key's plaintext escape.
                await expect(bind().get('task-retained')).rejects.toBeInstanceOf(PluginError);
                expect(decode).toHaveBeenCalledTimes(4);
                current = credentials;
            }
            revision += 1;
            status = 'invalid';
            await expect(bind().get('task-retained')).rejects.toBeInstanceOf(PluginError);
            expect(decode).toHaveBeenCalledTimes(credentials.encryption ? 5 : 4);
        } finally { decode.mockRestore(); }
    });

    it.each([plainCredentials, encryptedCredentials])('reuses decoded same-revision rows while checking envelope mode on $token', async credentials => {
        const decode = vi.spyOn(collectionCodec, 'decodePluginCollectionLogicalRowV1');
        let privateNote = 'first';
        let status = 'open';
        let revision = 3;
        let wrongEnvelope = false;
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => credentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async value => currentnessFor(value),
            http: { get: async () => ({ status: 200, data: {} }), post: async () => ({ status: 200, data: {
                row: { rowId: 'task-witness', revision, projection: { status }, content: wrongEnvelope
                    ? (credentials.encryption === null ? { t: 'encrypted', c: 'invalid' } : { t: 'plain', v: {} })
                    : credentials.encryption === null
                    ? { t: 'plain', v: { privateNote } }
                    : { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        payload: { privateNote }, material: { type: 'dataKey', machineKey: encryptedMachineKey },
                        randomBytes: length => new Uint8Array(length).fill(3),
                    }) } }, absenceEpoch: 0,
            } }) },
        });
        const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        if (!account) throw new Error('Expected Account Data binding');
        const collection = account.collection(collectionDefinition);
        try {
            expect((await collection.get('task-witness'))?.value.privateNote).toBe('first');
            privateNote = 'second';
            status = 'closed';
            expect((await collection.get('task-witness'))?.value).toEqual({ id: 'task-witness', status: 'open', privateNote: 'first' });
            expect(decode).toHaveBeenCalledTimes(1);
            wrongEnvelope = true;
            await expect(collection.get('task-witness')).rejects.toMatchObject({ code: 'plugin_collection_protocol_invalid' });
            expect(decode).toHaveBeenCalledTimes(1);
            wrongEnvelope = false;
            revision += 1;
            expect((await collection.get('task-witness'))?.value).toEqual({ id: 'task-witness', status: 'closed', privateNote: 'second' });
            expect(decode).toHaveBeenCalledTimes(2);
        } finally { decode.mockRestore(); }
    });

    it('retains a static Collection binding without losing declaration or occurrence admission', async () => {
        const controller = new AbortController();
        const post = vi.fn(async () => ({ status: 200, data: { row: null, absenceEpoch: 0 } }));
        const account = bindHost({ signal: controller.signal, post });
        const collection = account.collection(collectionDefinition);
        // Polling callers repeatedly resolve the same readonly declaration. Its
        // bound schema/validator belong to this occurrence, not each wake.
        for (let wake = 0; wake < 10; wake++) {
            expect(account.collection(collectionDefinition)).toBe(collection);
        }
        const forged = { ...collectionDefinition, schemaVersion: 2 };
        await expect(account.collection(forged).get('task-1')).rejects.toMatchObject({ code: 'plugin_collection_undeclared' });
        await expect(collection.get('task-1')).resolves.toBeNull();
        controller.abort();
        await expect(account.collection(collectionDefinition).get('task-1')).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
        const next = bindHost({ post });
        expect(next.collection(collectionDefinition)).not.toBe(collection);
        await expect(next.collection(collectionDefinition).get('task-1')).resolves.toBeNull();
    });

    it.each([plainCredentials, encryptedCredentials])('settles issued Account KV writes without replay for $token', async (credentials) => {
        for (const settlement of ['cancelled', 'retired', 'accountChanged', 'lost', 'malformed', 'conflict'] as const) {
            const wire = createAccountKvWireStore();
            const controller = new AbortController();
            let generationCurrent = true;
            let accountCurrent = true;
            let callbackCount = 0;
            let writeCount = 0;
            const account = bindHost({
                credentials,
                signal: controller.signal,
                isOccurrenceCurrent: () => generationCurrent,
                isCurrentAccount: () => accountCurrent,
                get: wire.get,
                post: async (url, body) => {
                    writeCount += 1;
                    const response = settlement === 'conflict'
                        ? { status: 200, data: { status: 'conflict', revision: 3 } }
                        : await wire.post(url, body);
                    if (settlement === 'cancelled' || settlement === 'conflict') controller.abort();
                    if (settlement === 'retired') generationCurrent = false;
                    if (settlement === 'accountChanged') accountCurrent = false;
                    if (settlement === 'lost') throw new Error('Acknowledgement lost after commit');
                    if (settlement === 'malformed') return { status: 200, data: {} };
                    return response;
                },
            });
            const result = account.kv.transaction(async (transaction) => {
                callbackCount += 1;
                await transaction.set('endpoint', 'changed', { expectedVersion: 'absent' });
                return 'callback-result';
            });
            if (settlement === 'lost' || settlement === 'malformed') {
                await expect(result).rejects.toMatchObject({ code: 'plugin_account_storage_outcome_unknown', retryable: false });
            } else if (settlement === 'conflict') {
                await expect(result).rejects.toMatchObject({ code: 'plugin_account_kv_conflict' });
            } else {
                await expect(result).resolves.toBe('callback-result');
            }
            expect(callbackCount).toBe(1);
            expect(writeCount).toBe(1);
            const retained = await wire.get();
            expect(retained.data).toMatchObject(settlement === 'conflict'
                ? { status: 'absent' }
                : { status: 'present', revision: 0 });
        }
    });

    it('omits Account Data before Account-lifetime admission while retaining typed errors after a bound scope moves', async () => {
        let accountScopeKey: string | null = null;
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted],
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => accountScopeKey === 'account-a',
            resolveAccountScopeKey: () => accountScopeKey,
            resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async (credentials) => currentnessFor(credentials),
            http: {
                get: async () => {
                    throw new Error('Account Data must reject before a transport read');
                },
                post: async () => {
                    throw new Error('Account Data must reject before a transport write');
                },
            },
        });
        const controller = new AbortController();
        const binding = {
            pluginId: PLUGIN_ID,
            occurrenceId: '1',
            signal: controller.signal,
            isOccurrenceCurrent: () => true,
        } as const;

        expect(host.bind(binding)).toBeNull();

        accountScopeKey = 'account-a';
        const account = host.bind(binding);
        if (!account) throw new Error('Expected Account Data after Account-lifetime admission');

        accountScopeKey = null;
        await expect(account.kv.get('cursor')).rejects.toMatchObject({
            code: 'plugin_account_storage_unavailable',
        } satisfies Partial<PluginError>);
    });

    it('uses the current Collection write rule before the Account recipient rotates', async () => {
        const contentRoot = new Uint8Array(32).fill(70);
        const credentials = { ...encryptedCredentials, encryption: { ...encryptedCredentials.encryption, contentRoot } };
        const mutation = vi.fn(async (_url: string, _body: string) => ({ status: 200, data: {
            status: 'updated', results: [{ rowId: 'task-1', revision: 1, deleted: false }], changeCursor: 1,
        } }));
        const account = bindHost({ credentials,
            currentness: () => ({ ...currentnessFor(credentials), accountScopedWriteV2At: 13 }),
            post: mutation,
        });
        await account.collection(collectionDefinition).put({ id: 'task-1', status: 'open', privateNote: 'current private value' },
            { expectedRevision: 'absent' });
        const request = PluginCollectionMutationRequestV1Schema.parse(JSON.parse(mutation.mock.calls[0]![1]));
        const operation = request.operations[0];
        if (operation?.kind !== 'put' || operation.content.t !== 'encrypted') throw new Error('Expected encrypted Collection value');
        expect(openAccountScopedBlobCiphertext({ kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: { type: 'contentRoot', contentRoot }, ciphertext: operation.content.c })).toMatchObject({
            format: 'account_scoped_v2', value: { privateNote: 'current private value' },
        });
    });

    it.each([true, false])('uses the admitted rotated-only Collection root (matches=%s)', async (matches) => {
        const contentRoot = new Uint8Array(32).fill(71);
        const locator = new Uint8Array(32).fill(72);
        const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(locator);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const credentials = { token: encryptedCredentials.token, encryption: {
            type: 'rotatedContent', contentRoot, recoveryLocator: locator,
        } } satisfies StoredCredentials;
        const mutation = vi.fn(async (_url: string, _body: string) => ({ status: 200, data: {
            status: 'updated', results: [{ rowId: 'task-1', revision: 1, deleted: false }], changeCursor: 1,
        } }));
        const account = bindHost({ credentials,
            currentness: () => ({ mode: 'e2ee', version: 3, updatedAt: 7, signingKeyFingerprint,
                contentKeyFingerprint: signingKeyFingerprint, accountScopedWriteV2At: 13,
                rotatedContentKeyFingerprint: matches ? computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey)
                    : signingKeyFingerprint,
                recipientEnvelopeReadiness: { status: 'available' } }),
            post: mutation,
        });
        const writing = account.collection(collectionDefinition).put({ id: 'task-1', status: 'open', privateNote: 'rotated private value' },
            { expectedRevision: 'absent' });
        if (!matches) {
            await expect(writing).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable', retryable: false });
            expect(mutation).not.toHaveBeenCalled();
            return;
        }
        await writing;
        const request = PluginCollectionMutationRequestV1Schema.parse(JSON.parse(mutation.mock.calls[0]![1]));
        const operation = request.operations[0];
        if (operation?.kind !== 'put' || operation.content.t !== 'encrypted') throw new Error('Expected encrypted Collection value');
        expect(openAccountScopedBlobCiphertext({ kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: { type: 'contentRoot', contentRoot }, ciphertext: operation.content.c })).toMatchObject({
            format: 'account_scoped_v2', value: { privateNote: 'rotated private value' },
        });
    });

    it.for(['current', '401', '503', 'retired', 'sharing-owner', 'sharing-resource', 'sharing-resource-401'] as const)(
        'opens a private Collection page after two replacements or preserves its read failure (%s)',
        async (historyResult, { onTestFinished }) => {
            let accountCurrent = true;
            const accountId = 'retained-collection-account';
            const homeId = 'srv_retained_collection_home';
            const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
            const olderSecret = new Uint8Array(32).fill(73);
            const olderRoot = deriveAccountContentRootV2(olderSecret);
            const previousRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(74));
            const recoverySecret = new Uint8Array(32).fill(75);
            const contentRoot = deriveAccountContentRootV2(recoverySecret);
            const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
            const locator = tweetnacl.sign.keyPair.fromSeed(olderSecret).publicKey;
            const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
            recipient.secretKey.fill(0);
            const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
            const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, recoverySecret,
                legacyContentKey: encryptedMachineKey, legacySecretboxKey: olderSecret,
                predecessorContentRoots: [olderRoot, previousRoot], randomBytes: tweetnacl.randomBytes });
            const binding = { v: 2 as const, homeId, accountId, ed25519Pk: wire(locator),
                xWingDraft11Pk: wire(recipient.publicKey), mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(signingSeed)),
                previousBindingDigest: computeAccountRecoveryHistoryDigestV1(previousRoot),
                historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
            const possessionSignature = wire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding),
                signingSeed, tweetnacl.randomBytes));
            let postActionRequest: ((path: string, body: unknown) => Readonly<{ status: number; data: unknown }>) | undefined;
            const kvRows = new Map<string, { key: string; value: string; version: number }>();
            const history = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                const path = new URL(url).pathname;
                if (path === '/v1/kv') {
                    const { mutations } = body as { mutations: { key: string; value: string; version: number }[] };
                    for (const { key, value, version } of mutations) kvRows.set(key, { key, value, version: version + 1 });
                    return { status: 200, data: { success: true, results: mutations.map(({ key, version }) => ({ key, version: version + 1 })) } };
                }
                if (postActionRequest && path !== ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                    expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                    return postActionRequest(path, body);
                }
                expect(path).toBe(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                expect(body).toEqual({ homeId, accountId, locator: wire(locator) });
                if (historyResult === 'retired') accountCurrent = false;
                if (historyResult === '401' || historyResult === 'sharing-resource-401') return { status: 401, data: {} };
                if (historyResult === '503' || historyResult === 'retired') return { status: 503, data: {} };
                return { status: 200, data: { binding, possessionSignature, historyCapsule: wire(capsule) } };
            });
            const authenticatedHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
                const path = new URL(String(url)).pathname;
                // Sealing to a recipient reads the Home's public identity; recovery history reads it signed in.
                if (path !== '/v1/features') {
                    expect(path).toBe('/v1/features/authenticated');
                    expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${token}`);
                }
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            });
            onTestFinished(() => { history.mockRestore(); authenticatedHome.mockRestore(); });
            const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 13 });
            const row = (rowId: string, root: Uint8Array) => ({
                rowId,
                revision: 1,
                projection: { status: 'open' },
                content: { t: 'encrypted' as const, c: sealPluginCollectionPrivatePayloadV1({
                    writePolicy, material: { type: 'contentRoot', contentRoot: root },
                    payload: { privateNote: rowId }, randomBytes: tweetnacl.randomBytes,
                }) },
            });
            const current = row('current', contentRoot);
            const retained = row('retained', olderRoot);
            const previous = row('previous', previousRoot);
            const sharingResource = historyResult === 'sharing-resource' || historyResult === 'sharing-resource-401';
            const sharedResource = async (stored: typeof current, root: Uint8Array, ownerAccountId: string): Promise<PluginCollectionSharingResourceV1> => {
                const dataKey = tweetnacl.randomBytes(32);
                const encrypted = collectionCodec.encodePluginCollectionLogicalValueV1({ contract: admitted,
                    isValidLogicalValue: (value): value is typeof value => true,
                    value: { id: stored.rowId, status: 'open', privateNote: stored.rowId }, encryptionMode: 'e2ee',
                    material: null, writePolicy: null, resourceDataKey: dataKey, ownerAccountId, randomBytes: tweetnacl.randomBytes });
                if (encrypted.status !== 'encoded') throw new Error('Expected the sharing row writer to encode the fixture');
                let encryptedDataKey: string;
                if (ownerAccountId === accountId) {
                    const envelope = sealOwnResourceDataKeyEnvelopeV1({ purpose: 'collection', dataKey,
                        contentRoot: root, randomBytes: tweetnacl.randomBytes });
                    encryptedDataKey = Buffer.from(envelope).toString('base64');
                } else {
                    const wrappingRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
                    wrappingRecipient.secretKey.fill(0);
                    const sealed = await sealAccountRecipientDataKey({ purpose: 'collection', dataKey,
                        randomBytes: tweetnacl.randomBytes, recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1({
                            ...binding, xWingDraft11Pk: wire(wrappingRecipient.publicKey),
                        }) } });
                    encryptedDataKey = sealed.encryptedDataKey;
                }
                dataKey.fill(0);
                return { ownerAccountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, rowId: stored.rowId,
                    access: ownerAccountId === accountId ? 'owner' : 'edit', encryptionMode: 'e2ee', encryptedDataKey,
                    row: { rowId: stored.rowId, revision: stored.revision, content: encrypted.content, projection: encrypted.projection } };
            };
            const sharedCurrent = sharingResource ? await sharedResource(current, contentRoot, 'sharing-owner') : undefined;
            const sharedPrevious = sharingResource ? await sharedResource(previous, previousRoot, 'sharing-owner') : undefined;
            const sharedRetained = sharingResource ? await sharedResource(retained, olderRoot, accountId) : undefined;
            // An ordinary query serves the Account's own rows only.
            const ownRows = sharedRetained ? [await sharedResource(current, contentRoot, accountId), await sharedResource(previous, previousRoot, accountId), sharedRetained] : [];
            // The Home's current state of the owner's shared row: its key copy, and whether an ordinary read serves it.
            const ownerRow = { copy: sharedRetained?.encryptedDataKey ?? null, commits: 0, ordinary: false };
            const currentRecipient = projectVerifiedOtherResourceRecipientV1({ ...binding });
            const ownedRequest = (path: string, body: unknown): Readonly<{ status: number; data: unknown }> | null => {
                const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
                const request = body as { ownerAccountId?: string; rowId?: string };
                if (!sharedRetained || request.ownerAccountId !== accountId || request.rowId !== retained.rowId) return null;
                const resource = { ...sharedRetained, encryptedDataKey: ownerRow.copy };
                if (path === paths.get) return { status: 200, data: resource };
                if (path === paths.census) return { status: 200, data: { ownerAccountId: accountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                    rowId: retained.rowId, encryptionMode: 'e2ee', access: 'owner', dataEncryptionKey: ownerRow.copy, callerDataEncryptionKey: ownerRow.copy,
                    recipients: [{ recipientAccountId: accountId, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                        signedXWingRecipient: { binding, possessionSignature }, recipientEd25519Pk: wire(locator),
                        contentPublicKeyFingerprint: currentRecipient.bindingFingerprint, encryptedDataKey: ownerRow.copy,
                        recipientContentPublicKeyFingerprint: ownerRow.copy === sharedRetained.encryptedDataKey ? null : currentRecipient.bindingFingerprint }] } };
                if (path === paths.commitKeys) {
                    const commit = PluginCollectionSharingCommitKeysRequestV1Schema.parse(body);
                    expect(commit).toMatchObject({ expectedDataEncryptionKey: ownerRow.copy, recipientKeyEnvelopes: [{ recipientAccountId: accountId,
                        recipientContentPublicKeyFingerprint: currentRecipient.bindingFingerprint }] });
                    ownerRow.copy = commit.recipientKeyEnvelopes[0]!.encryptedDataKey;
                    ownerRow.commits += 1;
                    return { status: 200, data: { appliedRecipientAccountIds: [accountId], skippedRecipientAccountIds: [] } };
                }
                // Every write below is refused by the Home while the owner's stored copy is still the earlier one.
                expect(ownerRow.copy).not.toBe(sharedRetained.encryptedDataKey);
                if (path === paths.setGrant) return { status: 200, data: { changed: true } };
                if (path !== paths.put) return null;
                const put = PluginCollectionSharingPutRequestV1Schema.parse(body);
                return { status: 200, data: { ...resource, row: { ...resource.row, revision: 2, content: put.content, projection: put.projection } } };
            };
            const page = [current, previous, retained];
            const requests: string[] = [];
            let updatedContent = retained.content.c;
            const credentials = { token, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: locator } } satisfies StoredCredentials;
            const currentness = (): AccountEncryptionCurrentnessResponse => ({ mode: 'e2ee', version: 3, updatedAt: 3, accountScopedWriteV2At: 13,
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator), contentKeyFingerprint: null,
                rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey),
                recipientEnvelopeReadiness: { status: 'available' } });
            const account = bindHost({
                isCurrentAccount: () => accountCurrent,
                credentials,
                currentness,
                get: async () => ({ status: 200, data: { absenceEpoch: 0, row: ownerRow.ordinary && sharedRetained
                    ? { ...sharedRetained.row, encryptedDataKey: ownerRow.copy } : current } }),
                post: async (url, body) => {
                    const path = new URL(url).pathname;
                    requests.push(path);
                    if (path === PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1) {
                        if (sharedCurrent && sharedPrevious && sharedRetained) {
                            return { status: 200, data: { rows: ownRows.map(resource => ({
                                ...resource.row, encryptedDataKey: resource.encryptedDataKey,
                            })), changeCursor: 3 } };
                        }
                        return { status: 200, data: { rows: page, changeCursor: 3 } };
                    }
                    const owned = ownedRequest(path, JSON.parse(body));
                    if (owned) return owned;
                    if (sharedRetained && path === PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1) {
                        expect(ownerRow.copy).not.toBe(sharedRetained.encryptedDataKey);
                        const [operation] = PluginCollectionMutationRequestV1Schema.parse(JSON.parse(body)).operations;
                        expect(operation).toMatchObject({ kind: 'put', content: { t: 'encrypted', k: 'collection' } });
                        return { status: 200, data: { status: 'updated', changeCursor: 4,
                            results: [{ rowId: retained.rowId, revision: 2, deleted: false }] } };
                    }
                    if (sharedCurrent && sharedPrevious && sharedRetained) {
                        const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
                        const resources = [sharedCurrent, sharedPrevious, sharedRetained];
                        if (path === paths.sharedWithMe) return { status: 200, data: { resources, nextCursor: null,
                            recipientKeyCensuses: [sharedRetained].map(resource => ({ ownerAccountId: resource.ownerAccountId,
                                pluginId: resource.pluginId, collectionId: resource.collectionId, rowId: resource.rowId,
                                encryptionMode: 'e2ee', access: resource.access, recipients: [], dataEncryptionKey: resource.encryptedDataKey,
                                callerDataEncryptionKey: resource.encryptedDataKey })) } };
                        if (path === paths.get) {
                            const request = JSON.parse(body);
                            const resource = resources.find(entry => entry.ownerAccountId === request.ownerAccountId && entry.rowId === request.rowId);
                            if (resource) return { status: 200, data: resource };
                        }
                        if (path === paths.census) return { status: 200, data: { ...JSON.parse(body), encryptionMode: 'e2ee',
                            access: 'edit', recipients: [], dataEncryptionKey: sharedCurrent.encryptedDataKey,
                            callerDataEncryptionKey: sharedCurrent.encryptedDataKey } };
                        if (path === paths.put) {
                            const request = PluginCollectionSharingPutRequestV1Schema.parse(JSON.parse(body));
                            expect(request).toMatchObject({ rowId: current.rowId, expectedRevision: current.revision });
                            return { status: 200, data: { ...sharedCurrent, row: { ...sharedCurrent.row, revision: 2,
                                content: request.content, projection: request.projection } } };
                        }
                        throw new Error(`Unexpected shared resource path ${path}`);
                    }
                    if (path === PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get) return { status: 200, data: {
                        ownerAccountId: accountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, rowId: retained.rowId,
                        access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null, row: retained,
                    } };
                    expect(path).toBe(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1);
                    const [operation] = PluginCollectionMutationRequestV1Schema.parse(JSON.parse(body)).operations;
                    if (operation?.kind !== 'put' || operation.content.t !== 'encrypted') throw new Error('Expected the next encrypted edit');
                    expect(operation.expectedRevision).toBe(retained.revision);
                    updatedContent = operation.content.c;
                    return { status: 200, data: { status: 'updated', changeCursor: 4,
                        results: [{ rowId: retained.rowId, revision: 2, deleted: false }] } };
                },
            });
            const collection = account.collection(collectionDefinition);
            await expect(collection.get(current.rowId)).resolves.toMatchObject({ value: { privateNote: 'current' } });
            expect(history).not.toHaveBeenCalled();
            if (historyResult === 'sharing-owner') {
                await expect(collection.sharing.get({ ownerAccountId: accountId, rowId: retained.rowId })).resolves.toEqual({
                    ownerAccountId: accountId, access: 'owner', rowId: retained.rowId, revision: retained.revision,
                    value: { id: retained.rowId, status: 'open', privateNote: retained.rowId },
                });
                expect(history).toHaveBeenCalledTimes(1);
                expect(requests).toEqual([PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get]);
                return;
            }
            if (sharedCurrent && sharedPrevious && sharedRetained) {
                const address = { ownerAccountId: sharedRetained.ownerAccountId, rowId: sharedRetained.rowId };
                const list = () => collection.sharing.sharedWithMe();
                if (historyResult === 'sharing-resource-401') {
                    await expect(collection.sharing.get(address)).rejects.toMatchObject({ code: 'not_authenticated' });
                    await expect(list()).rejects.toMatchObject({ code: 'not_authenticated' });
                    expect(history).toHaveBeenCalledTimes(2);
                    return;
                }
                const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
                const logical = (resource: PluginCollectionSharingResourceV1) => ({ ownerAccountId: resource.ownerAccountId,
                    access: resource.access, rowId: resource.rowId, revision: resource.row.revision,
                    value: { id: resource.rowId, status: 'open', privateNote: resource.rowId } });
                await expect(collection.sharing.get(address)).resolves.toEqual(logical(sharedRetained));
                await expect(list()).resolves.toEqual({ rows: [sharedCurrent, sharedPrevious, sharedRetained].map(logical) });
                expect(history).toHaveBeenCalledTimes(2);
                expect(requests).toEqual([paths.get, paths.sharedWithMe]);
                await expect(collection.query({ index: 'by-status', prefix: ['open'], order: 'asc' })).resolves.toMatchObject({
                    rows: ownRows.map(resource => ({ value: logical(resource).value })),
                });
                expect(history).toHaveBeenCalledTimes(3);
                const grant = { principal: { kind: 'account', accountId: 'new-recipient' }, accessLevel: 'edit', expectedRevision: 1 } as const;
                expect(ownerRow.commits, 'reading refreshes no key').toBe(0);
                const edit = { ...logical(sharedRetained).value, privateNote: 'owner edit' };
                const refreshesFor = async (write: () => Promise<unknown>) => {
                    ownerRow.copy = sharedRetained.encryptedDataKey;
                    const before = ownerRow.commits;
                    await write();
                    return ownerRow.commits - before;
                };
                const accountRoute = vi.spyOn(axios, 'get').mockImplementation(async url => {
                    const path = new URL(url).pathname;
                    if (!path.startsWith('/v1/kv/')) {
                        expect(path).toMatch(/^\/v1\/account\/encryption\/(seal-)?currentness$/);
                        return { status: 200, data: currentness() };
                    }
                    const row = kvRows.get(decodeURIComponent(path.slice('/v1/kv/'.length)));
                    return row ? { status: 200, data: row } : { status: 404, data: { error: 'not_found' } };
                });
                onTestFinished(() => accountRoute.mockRestore());
                expect(await refreshesFor(() => collection.sharing.setGrant(retained.rowId, grant)), 'share').toBe(1);
                const { readItemShareAdmissions } = await import('@/api/client/readShareRecord');
                const chosen = (await readItemShareAdmissions({ credentials, serverBaseUrl: 'https://collection-action.invalid' }, 'collection'))(
                    JSON.stringify([PLUGIN_ID, COLLECTION_ID, retained.rowId]));
                expect(['new-recipient', 'somebody-else'].map(id => chosen(id)), 'the person’s own record names whom they chose').toEqual([true, false]);
                expect(await refreshesFor(() => collection.sharing.put({ ...address, value: edit, expectedRevision: 1 })), 'shared edit').toBe(1);
                ownerRow.ordinary = true;
                expect(await refreshesFor(() => collection.put(edit, { expectedRevision: 1 })), 'ordinary write').toBe(1);
                ownerRow.ordinary = false;
                await collection.sharing.put({ ...address, value: edit, expectedRevision: 1 });
                expect(ownerRow.commits, 'a current copy is not refreshed again').toBe(3);
                ownerRow.copy = sharedRetained.encryptedDataKey;
                history.mockClear();
                requests.length = 0;
                const value = { ...logical(sharedCurrent).value, privateNote: 'next edit' };
                await expect(collection.sharing.put({ ownerAccountId: sharedCurrent.ownerAccountId, value, expectedRevision: 1 }))
                    .resolves.toMatchObject({ revision: 2, value });
                expect(history).not.toHaveBeenCalled();
                expect(requests).toEqual([paths.get, paths.put]);

                const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
                const { createCliPluginCollectionSharingActionDeps } = await import('@/session/actions/cliActionDeps/pluginCollectionSharing');
                postActionRequest = (path, body) => {
                    if (path === PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1) return { status: 200, data: { contract: admitted, access: 'writable' } };
                    if (path === paths.get) expect(PluginCollectionSharingGetRequestV1Schema.parse(body)).toMatchObject(address);
                    const owned = ownedRequest(path, body);
                    if (!owned) throw new Error(`Unexpected Action path ${path}`);
                    return owned;
                };
                const createExecutor = (actionCredentials: StoredCredentials) => createActionExecutor(createCliPluginCollectionSharingActionDeps({ credentials: actionCredentials }, {
                    serverId: 'retained-collection', serverHttpBaseUrl: 'https://collection-action.invalid',
                    admitAccount: async () => null,
                    resolveHeaders: async () => ({ Authorization: `Bearer ${token}` }),
                    openShareRecord: async () => ({ mode: 'needs_key' }),
                }));
                const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
                const context = { surface: 'cli', authority: 'present_user', actionsSettings: normalizeActionsSettingsV1({
                    v: 1, approvalWaivedSurfaces: { [PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1.put]: ['cli'] },
                }) } as const;
                const collectionRef = { pluginId: admitted.pluginId, collectionId: admitted.collectionId,
                    schemaVersion: admitted.schemaVersion, contractDigest: admitted.contractDigest };
                const actionIds = PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1;
                const executor = createExecutor(credentials);
                await expect(executor.execute(actionIds.get, { ...address, collectionRef }, context))
                    .resolves.toMatchObject({ ok: true, result: logical(sharedRetained) });
                await expect(executor.execute(actionIds.put, { ownerAccountId: address.ownerAccountId,
                    collectionRef, value: edit, expectedRevision: 1 }, context)).resolves.toMatchObject({ ok: true, result: { revision: 2, value: edit } });
                expect(ownerRow.commits, 'the Action refreshes the owner copy').toBe(4);
                ownerRow.copy = sharedRetained.encryptedDataKey;
                history.mockClear();
                const tokenExecutor = createExecutor({ ...credentials, credentialProvenance: 'api_token' });
                await expect(tokenExecutor.execute(actionIds.get, { ...address, collectionRef }, context))
                    .resolves.toMatchObject({ ok: false, errorCode: 'resource_encryption_material_unavailable' });
                expect(history.mock.calls.filter(([url]) => new URL(url).pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toEqual([]);
                return;
            }
            const query = collection.query({ index: 'by-status', prefix: ['open'], order: 'asc' });
            if (historyResult !== 'current') {
                const expected = historyResult === '401' ? { code: 'not_authenticated', response: { status: 401 } }
                    : { code: historyResult === 'retired' ? 'plugin_account_storage_unavailable' : 'account_kv_unavailable' };
                await expect(query).rejects.toMatchObject(expected);
                expect(history).toHaveBeenCalledTimes(1);
                expect(requests).toEqual([PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1]);
                return;
            }
            await expect(query).resolves.toMatchObject({
                rows: page.map(({ rowId, revision }) => ({ revision, value: { id: rowId, status: 'open', privateNote: rowId } })),
            });
            expect(history).toHaveBeenCalledTimes(1);
            await collection.put({ id: retained.rowId, status: 'closed', privateNote: 'next edit' }, { expectedRevision: retained.revision });
            expect(requests).toEqual([PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1]);
            expect(history).toHaveBeenCalledTimes(1);
            expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'contentRoot', contentRoot }, ciphertext: updatedContent }))
                .toEqual({ privateNote: 'next edit' });
        },
    );

    it('does not seal or mutate a Collection with stale local E2EE material', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: {
                status: 'updated',
                results: [{ rowId: 'task-1', revision: 1, deleted: false }],
                changeCursor: 1,
            },
        }));
        const randomBytes = vi.fn((length: number) => new Uint8Array(length).fill(3));
        const account = bindHost({
            credentials: encryptedCredentials,
            currentness: () => ({
                ...currentnessFor(encryptedCredentials),
                contentKeyFingerprint: 'aemk1_stale-content-key',
            }),
            get: async (url) => {
                if (url.endsWith('/v1/account/encryption')) {
                    return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                }
                throw new Error(`Unexpected Account Data GET: ${url}`);
            },
            post,
            randomBytes,
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'must not be sealed with a stale key',
        }, { expectedRevision: 'absent' })).rejects.toMatchObject({
            code: 'plugin_account_storage_unavailable',
        } satisfies Partial<PluginError>);
        expect(randomBytes).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });


    it('reuses a decrypted Account KV row across logical reads within one authority', async () => {
        const transport = {};
        let revision = 1;
        const get = vi.fn(async () => ({ status: 200, data: { status: 'present', revision,
            content: { t: 'plain', v: { v: 1, values: { a: { version: revision, value: 'a' }, b: { version: revision, value: 'b' } } } },
        } }));
        let observingChanges = true;
        const account = bindHost({ get, post: async () => ({ status: 200, data: { status: 'updated', revision: 2 } }),
            readTransportIdentity: () => transport, isAccountChangesCurrent: () => observingChanges });
        const change = (pluginId: string, cursor: number) => {
            const hint = { pluginDomain: 'dataKv' as const, pluginId, keys: ['a'] };
            publishPluginAccountKvChanges(ACCOUNT_SCOPE_KEY, [{ kind: 'pluginDomain', hint, cursor, changedAt: 1,
                entityId: buildPluginDomainAccountChangeEntityId(hint) }]);
        };
        try {
            await expect(Promise.all([account.kv.get('a'), account.kv.get('b')])).resolves.toEqual([
                { version: 1, value: 'a' }, { version: 1, value: 'b' },
            ]);
            change('example.unrelated', 2);
            await account.kv.list();
            expect(get).toHaveBeenCalledTimes(1);
            revision = 2;
            change(PLUGIN_ID, 3);
            await expect(account.kv.get('a')).resolves.toEqual({ version: 2, value: 'a' });
            expect(get).toHaveBeenCalledTimes(2);
            await account.kv.set('a', 'changed', { expectedVersion: 2 });
            expect(get).toHaveBeenCalledTimes(2);
            await account.kv.get('a');
            expect(get).toHaveBeenCalledTimes(3);
            publishPluginAccountCollectionWatchInvalidation({ kind: 'reset', accountScopeKey: ACCOUNT_SCOPE_KEY, changeCursor: 4 });
            await account.kv.get('b');
            expect(get).toHaveBeenCalledTimes(4);
            observingChanges = false;
            await account.kv.get('a');
            await account.kv.get('a');
            expect(get).toHaveBeenCalledTimes(6);
        } finally {
            retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        }
    });
    it('coalesces identical pending KV reads and lets fresh demand leave a stalled attempt behind', async () => {
        const complete = { status: 200, data: { status: 'absent' } };
        let shouldWait = false;
        let transport = {};
        const readSignals: AbortSignal[] = [];
        const get = vi.fn(async (_url: string, config: Readonly<Record<string, unknown>>) => {
            const signal = config.signal;
            if (!(signal instanceof AbortSignal)) throw new Error('Missing transport signal');
            readSignals.push(signal);
            if (!shouldWait) return complete;
            return await new Promise<typeof complete>((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        });
        const account = bindHost({ get, post: async () => complete, readTransportIdentity: () => transport });

        const burst = Array.from({ length: 12 }, () => account.kv.get('same'));
        await expect(Promise.all(burst)).resolves.toEqual(burst.map(() => null));
        expect(get).toHaveBeenCalledTimes(1);

        shouldWait = true;
        transport = {};
        const first = new AbortController();
        const second = new AbortController();
        const results = Promise.allSettled([
            account.kv.get('same', { signal: first.signal }),
            account.kv.get('same', { signal: second.signal }),
        ]);
        try {
            await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
            first.abort();
            expect(readSignals[1]?.aborted).toBe(false);
            shouldWait = false;
            await expect(account.kv.get('same', { fresh: true })).resolves.toBeNull();
            expect(get).toHaveBeenCalledTimes(3);
            expect(readSignals[1]?.aborted).toBe(false);
            second.abort();
            expect(await results).toMatchObject([
                { status: 'rejected', reason: { code: 'plugin_collection_cancelled' } },
                { status: 'rejected', reason: { code: 'plugin_collection_cancelled' } },
            ]);
            expect(readSignals[1]?.aborted).toBe(true);
        } finally {
            first.abort();
            second.abort();
            await results;
        }

        shouldWait = true;
        transport = {};
        const previousTransport = new AbortController();
        const oldRead = Promise.allSettled([account.kv.get('same', { signal: previousTransport.signal })]);
        try {
            await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(4));
            transport = {};
            shouldWait = false;
            await expect(account.kv.get('same')).resolves.toBeNull();
            expect(get).toHaveBeenCalledTimes(5);
            expect(readSignals[3]?.aborted).toBe(false);
        } finally {
            previousTransport.abort();
            await oldRead;
        }
    });

    it('does not seal or mutate Account KV with stale local E2EE material', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'updated', revision: 1 },
        }));
        const randomBytes = vi.fn((length: number) => new Uint8Array(length).fill(3));
        const account = bindHost({
            credentials: encryptedCredentials,
            currentness: () => ({
                ...currentnessFor(encryptedCredentials),
                contentKeyFingerprint: 'aemk1_stale-content-key',
            }),
            get: async (url) => {
                if (url.endsWith('/v1/account/encryption')) {
                    return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                }
                if (url.includes('/v1/account/plugin-storage/')) {
                    return { status: 200, data: { status: 'absent' } };
                }
                throw new Error(`Unexpected Account Data GET: ${url}`);
            },
            post,
            randomBytes,
        });

        await expect(account.kv.set('cursor', { value: 'must not be sealed with a stale key' }, {
            expectedVersion: 'absent',
        })).rejects.toMatchObject({
            code: 'plugin_account_storage_unavailable',
        } satisfies Partial<PluginError>);
        expect(randomBytes).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('rechecks E2EE currentness immediately before sealing an Account KV write', async () => {
        let currentnessRequests = 0;
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'updated', revision: 1 },
        }));
        const randomBytes = vi.fn((length: number) => new Uint8Array(length).fill(3));
        const account = bindHost({
            credentials: encryptedCredentials,
            currentness: () => {
                currentnessRequests += 1;
                return currentnessRequests === 1
                    ? currentnessFor(encryptedCredentials)
                    : {
                        ...currentnessFor(encryptedCredentials),
                        contentKeyFingerprint: 'aemk1_stale-content-key',
                    };
            },
            get: async (url) => {
                if (url.includes('/v1/account/plugin-storage/')) {
                    return { status: 200, data: { status: 'absent' } };
                }
                throw new Error(`Unexpected Account Data GET: ${url}`);
            },
            post,
            randomBytes,
        });

        await expect(account.kv.set('cursor', { value: 'must be rechecked before sealing' }, {
            expectedVersion: 'absent',
        })).rejects.toMatchObject({
            code: 'plugin_account_storage_unavailable',
        } satisfies Partial<PluginError>);
        expect(currentnessRequests).toBe(2);
        expect(randomBytes).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('keeps a plain Account keyless while writing a Collection', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: {
                status: 'updated',
                results: [{ rowId: 'task-plain', revision: 1, deleted: false }],
                changeCursor: 1,
            },
        }));
        const account = bindHost({
            post,
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-plain',
            status: 'open',
            privateNote: 'plain payload',
        }, { expectedRevision: 'absent' })).resolves.toMatchObject({
            rowId: 'task-plain',
            revision: 1,
        });
        expect(post).toHaveBeenCalledOnce();
    });

    it('writes Account KV when the current E2EE key fingerprint matches local material', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'updated', revision: 1 },
        }));
        const account = bindHost({
            credentials: encryptedCredentials,
            currentness: () => currentnessFor(encryptedCredentials),
            get: async (url) => {
                if (url.endsWith('/v1/account/encryption')) {
                    return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                }
                if (url.includes('/v1/account/plugin-storage/')) {
                    return { status: 200, data: { status: 'absent' } };
                }
                throw new Error(`Unexpected Account Data GET: ${url}`);
            },
            post,
        });

        await expect(account.kv.set('cursor', { value: 'current key' }, {
            expectedVersion: 'absent',
        })).resolves.toEqual({ version: 0 });
        expect(post).toHaveBeenCalledOnce();
    });

    it('rejects an identity tag request for a field the collection contract does not declare', async () => {
        const calls: HttpCall[] = [];
        const account = bindHost({
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return { status: 200, data: { status: 'updated', results: [], changeCursor: 1 } };
            },
        });
        const collection = account.collection(collectionDefinition);

        await expect(collection.identityTag({ field: 'privateNote', components: ['scope', '42'] }))
            .rejects.toMatchObject({ code: 'plugin_collection_invalid_value' } satisfies Partial<PluginError>);
        expect(calls).toEqual([]);
    });

    it('rejects an identity tag request for an index field the contract does not declare as mode-derived identity', async () => {
        // `identityFields` is what the Account transition owner reads to decide
        // that a row cannot be relocated across a mode change. Minting a tag for
        // a field outside that declaration produces a mode-bound value the
        // transition owner cannot see, so the row is silently rekeyed past and
        // left at an address its plugin can no longer derive.
        const calls: HttpCall[] = [];
        const account = bindHost({
            contracts: [rowIdOnlyIdentityAdmitted],
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return { status: 200, data: { status: 'updated', results: [], changeCursor: 1 } };
            },
        });
        const collection = account.collection(rowIdOnlyIdentityDefinition);

        await expect(collection.identityTag({ field: 'status', components: ['scope', '42'] }))
            .rejects.toMatchObject({ code: 'plugin_collection_invalid_value' } satisfies Partial<PluginError>);
        await expect(collection.identityTag({ field: 'id', components: ['scope', '42'] }))
            .resolves.toEqual(expect.any(String));
        expect(calls).toEqual([]);
    });

    it('stamps the bound plugin and collection into every declared-field identity tag', async () => {
        const account = bindHost({
            contracts: [identityAdmitted],
            post: async () => ({ status: 200, data: {} }),
        });
        const collection = account.collection(identityCollectionDefinition);

        const rowIdTag = await collection.identityTag({ field: 'id', components: ['scope', '42'] });
        const indexTag = await collection.identityTag({ field: 'status', components: ['scope', '42'] });

        expect(rowIdTag).toBe(derivePluginCollectionIdentityTagV1({
            accountEncryptionMode: 'plain',
            material: null,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            field: 'id',
            components: ['scope', '42'],
        }));
        expect(indexTag).not.toBe(rowIdTag);
        expect(rowIdTag).not.toBe(derivePluginCollectionIdentityTagV1({
            accountEncryptionMode: 'plain',
            material: null,
            pluginId: 'example.other',
            collectionId: COLLECTION_ID,
            field: 'id',
            components: ['scope', '42'],
        }));
    });

    it('derives the account-keyed identity tag arm on an E2EE Account', async () => {
        const account = bindHost({
            contracts: [identityAdmitted],
            credentials: encryptedCredentials,
            post: async () => ({ status: 200, data: {} }),
        });

        const tag = await account.collection(identityCollectionDefinition)
            .identityTag({ field: 'id', components: ['scope', '42'] });

        expect(tag).toBe(derivePluginCollectionIdentityTagV1({
            accountEncryptionMode: 'e2ee',
            material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) },
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            field: 'id',
            components: ['scope', '42'],
        }));
    });

    it('binds an executable migration definition to its exact static contract', async () => {
        const migratedDefinition = {
            ...collectionDefinition,
            schemaVersion: 2,
            readableSchemaVersions: [1],
            migrations: [{
                id: 'upgrade-v1-to-v2',
                fromSchemaVersion: 1,
                toSchemaVersion: 2,
                migrate: (value) => value,
            }],
        } satisfies PluginAccountCollectionDefinition;
        const migratedContribution = {
            ...contribution,
            schemaVersion: 2,
            readableSchemaVersions: [1],
            migrations: [{
                id: 'upgrade-v1-to-v2',
                fromSchemaVersion: 1,
                toSchemaVersion: 2,
            }],
        } satisfies PluginAccountCollectionContributionV1;
        const migratedContract = normalizePluginAccountCollectionContractV1({
            pluginId: PLUGIN_ID,
            contribution: migratedContribution,
        });
        const calls: HttpCall[] = [];
        const account = bindHost({
            contracts: [migratedContract],
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return {
                    status: 200,
                    data: {
                        status: 'updated',
                        results: [{ rowId: 'task-1', revision: 4, deleted: false }],
                        changeCursor: 12,
                    },
                };
            },
        });

        await expect(account.collection(migratedDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'migrated',
        }, { expectedRevision: 'absent' })).resolves.toMatchObject({
            rowId: 'task-1',
            revision: 4,
        });
        expect(calls).toEqual([expect.objectContaining({
            url: 'https://data.example.test/v1/plugins/data/mutate',
            body: expect.objectContaining({
                writerContext: {
                    schemaVersion: migratedContract.schemaVersion,
                    contractDigest: migratedContract.contractDigest,
                },
            }),
        })]);
    });

    it('rejects an unadmitted declaration and stamps the admitted identity, writer context, and logical split', async () => {
        const calls: HttpCall[] = [];
        const account = bindHost({
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return {
                    status: 200,
                    data: {
                        status: 'updated',
                        results: [{ rowId: 'task-1', revision: 4, deleted: false }],
                        changeCursor: 12,
                    },
                };
            },
        });
        const forged = {
            ...collectionDefinition,
            schemaVersion: 2,
        } satisfies PluginAccountCollectionDefinition;

        await expect(account.collection(forged).get('task-1')).rejects.toMatchObject({
            code: 'plugin_collection_undeclared',
        } satisfies Partial<PluginError>);
        expect(calls).toEqual([]);

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'keep private',
        }, { expectedRevision: 'absent' })).resolves.toEqual({
            rowId: 'task-1',
            revision: 4,
            value: {
                id: 'task-1',
                status: 'open',
                privateNote: 'keep private',
            },
        });

        expect(calls).toEqual([{
            url: 'https://data.example.test/v1/plugins/data/mutate',
            body: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: admitted.schemaVersion,
                    contractDigest: admitted.contractDigest,
                },
                operations: [{
                    kind: 'put',
                    rowId: 'task-1',
                    expectedRevision: 'absent',
                    expectedAbsenceEpoch: 0,
                    content: { t: 'plain', v: { privateNote: 'keep private' } },
                    projection: { status: 'open' },
                }],
            },
        }]);
    });

    it.each([plainCredentials, encryptedCredentials])('drops retired Collection fields on $token stored reads while keeping writes strict', async credentials => {
        const privatePayload = { privateNote: 'retained', retired: true };
        const content = credentials.encryption ? { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: credentials.encryption.machineKey }, payload: privatePayload,
            randomBytes: length => new Uint8Array(length).fill(3),
        }) } : { t: 'plain', v: privatePayload };
        const account = bindHost({ credentials,
            get: async () => ({ status: 200, data: { row: { rowId: 'task-retained', revision: 3,
                content, projection: { status: 'open', retired: true } }, absenceEpoch: 0 } }),
            post: async () => { throw new Error('Invalid writes must not reach HTTP'); },
        });
        const collection = account.collection(collectionDefinition);
        await expect(collection.get('task-retained')).resolves.toEqual({ rowId: 'task-retained', revision: 3,
            value: { id: 'task-retained', status: 'open', privateNote: 'retained' },
        });
        await expect(collection.put({ id: 'task-new', status: 'open', privateNote: 'new', retired: true }, { expectedRevision: 'absent' }))
            .rejects.toMatchObject({ code: 'plugin_collection_invalid_value' });
    });

    describe('release-less Account declaration claim', () => {
        const CLAIM_URL = 'https://data.example.test/v1/plugins/availability/collection-writers/claim';
        const declaredManifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: PLUGIN_ID,
            version: '1.4.0',
            displayName: 'Tasks',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: { accountCollections: [contribution] },
        });

        function claimingHost(params: Readonly<{
            writerClaims?: AccountPluginDataStorageHostDependencies['writerClaims'];
            contracts?: readonly NormalizedPluginAccountCollectionContractV1[];
            resolveReleaseLessDeclaration?: (pluginId: string) => ParsedPluginManifestV2 | null;
            resolveReleaseLessCollectionMigrations?: () => Promise<import('@happier-dev/plugin-sdk').PluginAccountCollectionMigrationRuntimeProjection>;
            readCredentials?: AccountPluginDataStorageHostDependencies['readCredentials'];
            resolveAccountEncryptionCurrentness?: AccountPluginDataStorageHostDependencies['resolveAccountEncryptionCurrentness'];
            resolveBaseUrl?: AccountPluginDataStorageHostDependencies['resolveBaseUrl'];
            scopeKey: () => string;
            post: AccountPluginDataHttpClient['post'];
        }>) {
            const host = createAccountPluginDataStorageHost({
                ...(params.writerClaims ? { writerClaims: params.writerClaims } : {}),
                contracts: params.contracts ?? [admitted],
                readCredentials: params.readCredentials ?? (async () => plainCredentials),
                isCurrentAccount: () => true,
                resolveAccountScopeKey: params.scopeKey,
                resolveBaseUrl: params.resolveBaseUrl ?? (() => 'https://data.example.test'),
                resolveAccountEncryptionCurrentness: params.resolveAccountEncryptionCurrentness ?? (async (credentials) => currentnessFor(credentials)),
                ...(params.resolveReleaseLessDeclaration
                    ? { resolveReleaseLessDeclaration: params.resolveReleaseLessDeclaration }
                    : {}),
                ...(params.resolveReleaseLessCollectionMigrations
                    ? { resolveReleaseLessCollectionMigrations: params.resolveReleaseLessCollectionMigrations }
                    : {}),
                http: {
                    get: async () => ({ status: 200, data: { mode: 'plain', updatedAt: 1 } }),
                    post: params.post,
                },
            });
            return Object.assign((occurrenceId = '1', consumerId?: string) => {
                const account = host.bind({
                    pluginId: PLUGIN_ID,
                    occurrenceId,
                    consumerId,
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                });
                if (!account) throw new Error('Expected Account Data host binding');
                return account;
            }, { publish: (occurrenceId = '1') => host.claimReleaseLessDeclaration({
                pluginId: PLUGIN_ID, occurrenceId, signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            }) });
        }

        function recordingPost(
            calls: string[],
            claimResponse = { status: 200, data: {} as unknown },
            manifest: ParsedPluginManifestV2 = declaredManifest,
            readResponse = { status: 200, data: { row: null, absenceEpoch: 0 } as unknown },
        ) {
            return async (url: string, body: string) => {
                calls.push(url);
                if (url === CLAIM_URL) {
                    // This Home already holds the admitted declaration.
                    expect(JSON.parse(body)).toEqual({ pluginId: manifest.id,
                        manifestDigestSha256: computePluginManifestDigestV2(manifest) });
                    return claimResponse;
                }
                return readResponse;
            };
        }

        it('holds a signed own-Account read until the installed writer registers at its Home', async () => {
            const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
            const accountId = 'installed-owner';
            const token = (id: string, signature: string) =>
                `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.${signature}`;
            const installed = { ...encryptedCredentials, token: token(accountId, 'installed') };
            const requester = { ...encryptedCredentials, token: token(accountId, 'requester') };
            const guest = { ...plainCredentials, token: token('another-person', 'guest') };
            const home = 'https://data.example.test';
            const claimStarted = Promise.withResolvers<void>();
            const releaseClaim = Promise.withResolvers<void>();
            const reads: string[] = [];
            let registered = false;
            const currentness = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => ({
                status: 200, data: currentnessFor(config?.headers?.Authorization === `Bearer ${guest.token}` ? guest : requester),
            }));
            const host = createAccountPluginDataStorageHost({
                contracts: [admitted],
                readCredentials: async () => installed,
                resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(installed),
                resolveBaseUrl: () => home,
                isCurrentAccount: credentials => credentials === installed,
                resolveAccountEncryptionCurrentness: async credentials => currentnessFor(credentials),
                resolveReleaseLessDeclaration: () => declaredManifest,
                http: {
                    get: async () => ({ status: 200, data: currentnessFor(installed) }),
                    post: async (url, _body, config) => {
                        const headers = config.headers;
                        const authorization = typeof headers === 'object' && headers !== null && 'Authorization' in headers
                            ? headers.Authorization : undefined;
                        if (url === CLAIM_URL) {
                            expect(authorization === `Bearer ${installed.token}`).toBe(true);
                            claimStarted.resolve();
                            await releaseClaim.promise;
                            registered = true;
                            return { status: 200, data: {} };
                        }
                        reads.push(authorization === `Bearer ${guest.token}` ? 'guest'
                            : authorization === `Bearer ${requester.token}` ? 'requester' : 'unexpected bearer');
                        return registered ? { status: 200, data: { row: null, absenceEpoch: 0 } }
                            : { status: 404, data: { error: 'collection_unavailable' } };
                    },
                },
            });
            const lifetime = new AbortController();
            const binding = { pluginId: PLUGIN_ID, occurrenceId: 'fresh-pairing', signal: lifetime.signal,
                isOccurrenceCurrent: () => !lifetime.signal.aborted };
            const requesterCollection = (id: string, credentials: StoredCredentials) => {
                const authorization = {
                    binding: { accountId: id, custodianAccountId: accountId, authentication: { kind: 'account' } },
                    requesterAccountProjection: { [requesterActionContext]: {
                        credentials, serverHttpBaseUrl: home, isCurrent: async () => true,
                    } },
                };
                return host.bind({ ...binding, requester: { accountId: id,
                    approvalContext: { externalActionExecutionAuthorization: authorization } as never,
                } })!.collection(collectionDefinition);
            };
            const publication = host.claimReleaseLessDeclaration(binding);
            try {
                await claimStarted.promise;
                const collection = requesterCollection(accountId, requester);
                const read = collection.get('task-1').catch((error: unknown) => error);
                const operation = new AbortController();
                const cancelled = collection.get('cancelled-row', { signal: operation.signal }).catch((error: unknown) => error);
                await expect(requesterCollection('another-person', guest).get('task-1')).rejects
                    .toMatchObject({ code: 'collection_unavailable' });
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(reads).toEqual(['guest']);
                operation.abort();
                expect(await cancelled).toMatchObject({ code: 'plugin_collection_cancelled' });
                releaseClaim.resolve();
                await expect(read).resolves.toBeNull();
                expect(reads).toEqual(['guest', 'requester']);
            } finally {
                releaseClaim.resolve();
                await publication;
                lifetime.abort();
                currentness.mockRestore();
            }
        });

        it('waits once for a shared writer attempt across concurrent demand and reuses its settled result', async () => {
            vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
            let release!: () => void;
            let started!: () => void;
            let firstDemandWaiting!: () => void;
            const claimStarted = new Promise<void>(resolve => { started = resolve; });
            const claimBoundary = new Promise<void>(resolve => { release = resolve; });
            const firstWait = new Promise<void>(resolve => { firstDemandWaiting = resolve; });
            const requestId = '70cc64d3-0386-4914-b7d8-713b7879e99f';
            const sink = vi.spyOn(logger, 'debugLocalFile').mockImplementation((_message, record: unknown) => {
                if (record && typeof record === 'object' && 'stage' in record && record.stage === 'collection.writer_claim.wait.begin'
                    && 'rootRequestId' in record && record.rootRequestId === requestId) firstDemandWaiting();
            });
            const calls: string[] = [];
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => 'private-account-scope-marker',
                post: async (url) => {
                    calls.push(url);
                    if (url === CLAIM_URL) { started(); await claimBoundary; return { status: 200, data: {} }; }
                    if (url.endsWith('/v1/plugins/data/query')) return { status: 200, data: { rows: [], changeCursor: 1 } };
                    return { status: 200, data: { row: null, absenceEpoch: 0 } };
                },
            });
            try {
                const collection = bind('1', 'example.tasks:resource:task-list').collection(collectionDefinition);
                const publication = bind.publish();
                await claimStarted;
                const pending = runTracedExternalActionStage('action.invoke', `rpc_${requestId}`, 'contributed.target_invoke', () =>
                    collection.get('private-row-marker'));
                await firstWait;
                const concurrent = bind().collection(collectionDefinition).get('second-row');
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(calls).toEqual([CLAIM_URL]);
                release();
                await expect(pending).resolves.toBeNull();
                await expect(concurrent).resolves.toBeNull();
                await publication;
                await collection.query({ index: 'by-status', order: 'asc' });
                expect(calls.filter(url => url === CLAIM_URL)).toHaveLength(1);
                const records = sink.mock.calls.filter(([message]) => message === '[external-action-stage]');
                const claimHttp = records.find(([, record]) => record && typeof record === 'object'
                    && 'stage' in record && record.stage === 'collection.http.claim.end');
                expect(claimHttp).toEqual(['[external-action-stage]', expect.objectContaining({
                    claimAttemptId: expect.any(String), httpStatus: 200, elapsedMs: expect.any(Number),
                })]);
                const claimRecord = claimHttp?.[1];
                const claimId = claimRecord && typeof claimRecord === 'object' && 'claimAttemptId' in claimRecord
                    ? claimRecord.claimAttemptId : undefined;
                expect(claimId).toEqual(expect.any(String));
                expect(records.filter(([, record]) => record && typeof record === 'object'
                    && 'stage' in record && record.stage === 'collection.writer_claim.wait.end')).toHaveLength(1);
                expect(records).toContainEqual(['[external-action-stage]', expect.objectContaining({
                    rootRequestId: requestId, stage: 'collection.writer_claim.wait.end', claimAttemptId: claimId,
                    elapsedMs: expect.any(Number),
                })]);
                expect(records).toContainEqual(['[external-action-stage]', expect.objectContaining({
                    stage: 'collection.writer_claim.start', claimAttemptId: claimId, claimAbsent: true,
                    pluginId: PLUGIN_ID, claimOccurrenceId: '1', claimProducerPid: process.pid,
                    claimProducerKind: 'cli',
                    collectionPreparationTriggerKind: 'declaration-publication',
                })]);
                expect(records).toContainEqual(['[external-action-stage]', expect.objectContaining({
                    rootRequestId: requestId, stage: 'collection.http.get.end', httpStatus: 200,
                    pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, operationId: 'example.tasks:resource:task-list',
                })]);
                expect(records).toContainEqual(['[external-action-stage]', expect.objectContaining({
                    stage: 'collection.http.query.end', httpStatus: 200,
                    pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, operationId: 'example.tasks:resource:task-list',
                })]);
                expect(JSON.stringify(records)).not.toContain('private-');
            } finally { release(); sink.mockRestore(); vi.unstubAllEnvs(); }
        });

        it.each([
            ['Collection', 'queued'], ['Collection', 'in flight'],
            ['declaration', 'queued'], ['declaration', 'in flight'],
        ] as const)('settles the demanded %s while background claims are %s', async (demand, phase) => {
            const unrelated = PluginManifestV2Schema.parse({ ...declaredManifest, id: 'example.unrelated' });
            const prepared = Promise.withResolvers<void>();
            const releaseTransport = Promise.withResolvers<void>();
            const started = Promise.withResolvers<void>();
            const releaseResponse = Promise.withResolvers<void>();
            const calls: HttpCall[] = [];
            const host = createAccountPluginDataStorageHost({
                contracts: [admitted],
                readCredentials: async () => plainCredentials,
                isCurrentAccount: () => true,
                resolveAccountScopeKey: () => 'collection-demand-priority',
                resolveBaseUrl: () => 'https://data.example.test',
                resolveAccountEncryptionCurrentness: async credentials => currentnessFor(credentials),
                resolveReleaseLessDeclaration: id => id === PLUGIN_ID ? declaredManifest : unrelated,
                http: {
                    get: async () => { throw new Error('Unexpected HTTP GET'); },
                    post: async (url, body) => {
                        const payload: unknown = JSON.parse(body);
                        calls.push({ url, body: payload });
                        if (url.endsWith(PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1)) {
                            started.resolve();
                            await releaseResponse.promise;
                            const { claims } = PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(payload);
                            return { status: 200, data: { results: claims.map(claim => ({
                                pluginId: 'manifest' in claim ? claim.manifest.id : claim.pluginId,
                            })) } };
                        }
                        if (url === CLAIM_URL) return { status: 200, data: {} };
                        return { status: 200, data: { row: null, absenceEpoch: 0 } };
                    },
                },
            });
            const binding = (pluginId: string) => ({
                pluginId, occurrenceId: 'instrumented-startup', signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            });
            if (phase === 'in flight') releaseTransport.resolve();
            const background = host.claimReleaseLessDeclarations([binding(PLUGIN_ID), binding(unrelated.id)], undefined, {
                onPrepared: prepared.resolve,
                transportReady: releaseTransport.promise,
            });
            const collection = host.bind(binding(PLUGIN_ID))?.collection(collectionDefinition);
            if (!collection) throw new Error('Expected Account Data host binding');
            await (phase === 'in flight' ? started.promise : prepared.promise);

            let receipt: PromiseSettledResult<unknown>[] | undefined;
            // Daemon startup waits for one plugin's declaration, and every plugin Action waits for startup.
            const reads = Promise.allSettled(demand === 'Collection'
                ? [collection.get('first'), collection.get('second')]
                : [host.claimReleaseLessDeclaration(binding(PLUGIN_ID)), host.claimReleaseLessDeclaration(binding(PLUGIN_ID))])
                .then(results => { receipt = results; });
            try {
                await vi.waitFor(() => expect(receipt?.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']));
                expect(calls.filter(({ url }) => url === CLAIM_URL).map(({ body }) => body)).toEqual([
                    { pluginId: PLUGIN_ID, manifestDigestSha256: computePluginManifestDigestV2(declaredManifest) },
                ]);
            } finally {
                releaseTransport.resolve();
                releaseResponse.resolve();
                await Promise.allSettled([reads, background]);
            }
            const batch = calls.find(({ url }) => url.endsWith(PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1));
            const claims = PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(batch?.body).claims;
            expect(claims.map(claim => 'manifest' in claim ? claim.manifest.id : claim.pluginId))
                .toEqual(phase === 'queued' ? [unrelated.id] : [PLUGIN_ID, unrelated.id]);
            await expect(collection.get('after-publication')).resolves.toBeNull();
            expect(calls.filter(({ url }) => url === CLAIM_URL)).toHaveLength(1);
        });

        it('claims a daemon-selected plugin declaration once per Account before its first Collection operation', async () => {
            const calls: string[] = [];
            let scopeKey = 'account-a';
            const bind = claimingHost({
                resolveReleaseLessDeclaration: (pluginId) => (pluginId === PLUGIN_ID ? declaredManifest : null),
                scopeKey: () => scopeKey,
                post: recordingPost(calls),
            });

            const account = bind();
            await account.collection(collectionDefinition).get('task-1');
            await bind().collection(collectionDefinition).get('task-2');
            expect(calls.filter((url) => url === CLAIM_URL)).toHaveLength(1);
            expect(calls.indexOf(CLAIM_URL)).toBeLessThan(
                calls.indexOf('https://data.example.test/v1/plugins/data/get'),
            );

            scopeKey = 'account-b';
            await bind().collection(collectionDefinition).get('task-3');
            expect(calls.filter((url) => url === CLAIM_URL)).toHaveLength(2);
        });

        it('publishes event-only declarations explicitly without claiming on an unused storage binding', async () => {
            const eventOnlyManifest = PluginManifestV2Schema.parse({
                ...declaredManifest,
                contributes: {
                    events: [{
                        id: 'message-received',
                        kind: 'event',
                        title: 'Message received',
                        payloadSchema: { type: 'object', additionalProperties: false },
                    }],
                },
            });
            const calls: string[] = [];
            const readCredentials = vi.fn(async () => plainCredentials);
            const bind = claimingHost({
                contracts: [],
                readCredentials,
                resolveReleaseLessDeclaration: () => eventOnlyManifest,
                scopeKey: () => 'account-a',
                post: recordingPost(calls, { status: 200, data: {} }, eventOnlyManifest),
            });

            bind();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(readCredentials).not.toHaveBeenCalled();
            expect(calls).toEqual([]);
            await bind.publish();
            expect(calls).toEqual([CLAIM_URL]);
        });

        it('does not repeat a failed declaration batch on unchanged background publication ticks', async () => {
            const writerClaims: NonNullable<AccountPluginDataStorageHostDependencies['writerClaims']> = new Map();
            let claims = 0;
            let available = false;
            const tick = async (occurrenceId: string, manifest = declaredManifest) => {
                const bind = claimingHost({ writerClaims,
                    resolveReleaseLessDeclaration: () => manifest,
                    scopeKey: () => 'failed-publication-account',
                    post: async url => {
                        if (url === CLAIM_URL) {
                            claims += 1;
                            return available ? { status: 200, data: {} }
                                : { status: 503, data: {} };
                        }
                        return { status: 200, data: { row: null, absenceEpoch: 0 } };
                    },
                });
                bind(occurrenceId);
                await bind.publish(occurrenceId);
                return bind;
            };
            await tick('first');
            expect(claims).toBe(1);
            let latest = await tick('reload-1', PluginManifestV2Schema.parse(declaredManifest));
            for (let index = 2; index <= 8; index += 1) {
                latest = await tick(`reload-${index}`, PluginManifestV2Schema.parse(declaredManifest));
            }
            expect(claims).toBe(1);
            // A real operation is the recovery boundary, even with unchanged inputs.
            available = true;
            await expect(latest('reload-8').collection(collectionDefinition).get('task-1')).resolves.toBeNull();
            expect(claims).toBe(2);
            await tick('recovered');
            expect(claims).toBe(2);
            await tick('changed', PluginManifestV2Schema.parse({ ...declaredManifest, version: '1.5.0' }));
            expect(claims).toBe(3);
        });

        it.each(['network', '503', '503-with-conflict-body'] as const)('retries a transient %s claim failure on the next operation', async (failure) => {
            const calls: string[] = [];
            let failClaim = true;
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => 'account-a',
                post: async (url, body) => {
                    if (url === CLAIM_URL && failClaim) {
                        calls.push(url);
                        failClaim = false;
                        if (failure === 'network') throw new Error('Connection reset');
                        return { status: 503, data: failure === '503-with-conflict-body'
                            ? { error: 'plugin_collection_contract_conflict' } : {} };
                    }
                    return await recordingPost(calls)(url, body);
                },
            });

            const collection = bind().collection(collectionDefinition);
            await Promise.all(Array.from({ length: 8 }, (_, index) =>
                expect(collection.get(`concurrent-${index}`)).resolves.toBeNull()));
            expect(calls.filter((url) => url === CLAIM_URL)).toHaveLength(1);
            await collection.get('task-2');
            await collection.get('task-3');
            expect(calls.filter((url) => url === CLAIM_URL)).toHaveLength(2);
        });

        it('sends the canonical declaration digest without transport reparsing', async () => {
            const encodedClaim = JSON.stringify({ pluginId: declaredManifest.id,
                manifestDigestSha256: computePluginManifestDigestV2(declaredManifest) });
            const claimBodies: unknown[] = [];
            // Axios's adapter is the actual HTTP boundary. Keep its real request
            // transforms and the host's serializers, validators and retry owner.
            const transport = axios.create({
                adapter: async config => {
                    const claim = config.url === CLAIM_URL;
                    if (claim) claimBodies.push(config.data);
                    return { config, headers: {}, statusText: '',
                        status: claim ? 503 : 200,
                        data: claim ? {} : { row: null, absenceEpoch: 0 } };
                },
            });
            // Passive native-engine observations measure the expensive work
            // itself; neither JSON operation has a substituted implementation.
            const parse = vi.spyOn(JSON, 'parse');
            try {
                const bind = claimingHost({
                    resolveReleaseLessDeclaration: () => declaredManifest,
                    scopeKey: () => 'encoded-declaration-retry',
                    post: async (url, body, config) => await transport.post(url, body, config),
                });
                const collection = bind().collection(collectionDefinition);
                await expect(collection.get('task-1')).resolves.toBeNull();
                await expect(collection.get('task-2')).resolves.toBeNull();
                expect(claimBodies).toEqual([encodedClaim, encodedClaim]);
                expect(parse.mock.calls.filter(([value]) => value === encodedClaim)).toHaveLength(0);
            } finally {
                parse.mockRestore();
            }
        });

        it('retains a deterministic refusal for repeated and concurrent operations, with a typed remedy', async () => {
            const calls: string[] = [];
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => 'gu-refused-account',
                post: recordingPost(calls, { status: 409, data: { error: 'plugin_collection_contract_conflict', collectionId: 'session-links' } }, declaredManifest,
                    { status: 404, data: { error: 'collection_unavailable' } }),
            });
            const collection = bind().collection(collectionDefinition);
            const first = await Promise.allSettled([collection.get('task-1')]);
            for (let index = 0; index < 5; index += 1) await Promise.allSettled([collection.get(`sequential-${index}`)]);
            const operations = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => (
                bind().collection(collectionDefinition).get(`task-${index + 2}`)
            )));
            expect(calls.filter(url => url === CLAIM_URL)).toEqual([CLAIM_URL]);
            expect(first[0]).toMatchObject({ status: 'rejected', reason: {
                code: 'plugin_collection_contract_conflict',
                message: expect.stringMatching(/session-links.*schemaVersion.*migration/i),
                details: { collectionId: 'session-links' },
            } });
            expect(operations.every((result) => result.status === 'rejected'
                && result.reason instanceof PluginError
                && result.reason.code === 'plugin_collection_contract_conflict')).toBe(true);
        });

        it.each([
            { claim: 'conflicting', response: { status: 409, data: { error: 'plugin_collection_contract_conflict', collectionId: 'session-links' } },
                expected: { code: 'plugin_collection_contract_conflict', details: { collectionId: 'session-links' } } },
            { claim: 'admitted', response: { status: 200, data: {} }, expected: { code: 'collection_update_required' } },
        ])('names the real cause when a read is refused after a $claim writer claim', async ({ claim, response, expected }) => {
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => `refused-read-${claim}`,
                post: async url => url === CLAIM_URL ? response
                    : { status: 409, data: { error: 'collection_update_required' } },
            });
            await expect(bind().collection(collectionDefinition).get('task-1')).rejects.toMatchObject(expected);
        });

        it('reads through server admission after a writer conflict while retaining the exact write refusal', async () => {
            const calls: string[] = [];
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => 'compatible-retained-reader',
                post: async (url) => {
                    calls.push(url);
                    if (url === CLAIM_URL) return { status: 409, data: { error: 'plugin_collection_contract_conflict' } };
                    return { status: 200, data: { row: { rowId: 'task-1', revision: 2,
                        content: { t: 'plain', v: { privateNote: 'retained', addedPrivateField: 'new' } },
                        projection: { status: 'open' } }, absenceEpoch: 0 } };
                },
            });
            const collection = bind().collection(collectionDefinition);
            await expect(collection.get('task-1')).resolves.toEqual({ rowId: 'task-1', revision: 2,
                value: { id: 'task-1', status: 'open', privateNote: 'retained' } });
            await expect(collection.put({ id: 'task-1', status: 'open', privateNote: 'old' }, { expectedRevision: 2 }))
                .rejects.toMatchObject({ code: 'plugin_collection_contract_conflict' });
            expect(calls).toEqual([CLAIM_URL, 'https://data.example.test/v1/plugins/data/get']);
        });
        it.each(['route', 'network', '503-with-read-refusal'] as const)('preserves a genuine %s read failure after a writer conflict', async failure => {
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => `retained-reader-${failure}`,
                post: async url => {
                    if (url === CLAIM_URL) return { status: 409, data: { error: 'plugin_collection_contract_conflict' } };
                    if (failure === 'network') throw new Error('Connection reset');
                    return failure === 'route' ? { status: 404, data: { error: 'Not Found' } }
                        : { status: 503, data: { error: 'collection_unavailable' } };
                },
            });
            await expect(bind().collection(collectionDefinition).get('task-1')).rejects.toMatchObject({
                code: failure === '503-with-read-refusal' ? 'collection_unavailable' : 'plugin_account_storage_unavailable',
            });
        });

        it('sends no extra claims for unchanged host re-activations and exactly one for a changed declaration', async () => {
            const writerClaims: NonNullable<AccountPluginDataStorageHostDependencies['writerClaims']> = new Map();
            let manifest = declaredManifest;
            let claims = 0;
            const reactivate = async (occurrenceId: string, declaration = manifest) => {
                const bind = claimingHost({ writerClaims,
                    resolveReleaseLessDeclaration: () => declaration,
                    scopeKey: () => 'reactivation-account',
                    post: async url => {
                        if (url === CLAIM_URL) { claims += 1; return { status: 200, data: {} }; }
                        return { status: 200, data: { row: null, absenceEpoch: 0 } };
                    },
                });
                await expect(bind(occurrenceId).collection(collectionDefinition).get('task-1')).resolves.toBeNull();
            };
            await reactivate('first');
            expect(claims).toBe(1);
            for (let index = 0; index < 20; index += 1) {
                manifest = PluginManifestV2Schema.parse(declaredManifest);
                await reactivate(`unchanged-${index}`);
            }
            expect(claims).toBe(1);
            await Promise.all(Array.from({ length: 10 }, (_, index) => reactivate(
                `concurrent-${index}`, PluginManifestV2Schema.parse(declaredManifest),
            )));
            expect(claims).toBe(1);
            manifest = PluginManifestV2Schema.parse({ ...declaredManifest, version: '1.5.0',
                contributes: { ...declaredManifest.contributes, accountCollections: [{ ...contribution, schemaVersion: 2 }] },
            });
            await reactivate('changed');
            expect(claims).toBe(2);
            await reactivate('changed-again');
            expect(claims).toBe(2);
            // Independent hosts still perform their own first admission.
            const independent = claimingHost({ resolveReleaseLessDeclaration: () => manifest,
                scopeKey: () => 'reactivation-account', post: async url => {
                    if (url === CLAIM_URL) { claims += 1; return { status: 200, data: {} }; }
                    return { status: 200, data: { row: null, absenceEpoch: 0 } };
                },
            });
            await expect(independent().collection(collectionDefinition).get('task-1')).resolves.toBeNull();
            expect(claims).toBe(3);
        });

        it('reclaims a refused declaration only when its declaration, occurrence or Account changes', async () => {
            let manifest = declaredManifest;
            let scope = 'gu-changed-account-a';
            let claims = 0;
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => manifest,
                scopeKey: () => scope,
                post: async url => {
                    if (url !== CLAIM_URL) return { status: 404, data: { error: 'collection_unavailable' } };
                    claims += 1;
                    return { status: 409, data: { error: 'plugin_collection_contract_conflict' } };
                },
            });
            const refused = async (occurrenceId = '1') => {
                await expect(bind(occurrenceId).collection(collectionDefinition).get('task-1'))
                    .rejects.toMatchObject({ code: 'plugin_collection_contract_conflict' });
            };
            await refused();
            await refused();
            expect(claims).toBe(1);
            manifest = PluginManifestV2Schema.parse({ ...declaredManifest, displayName: 'Corrected Tasks' });
            await refused();
            expect(claims).toBe(2);
            await refused('2');
            expect(claims).toBe(3);
            scope = 'gu-changed-account-b';
            await refused('2');
            expect(claims).toBe(4);
        });

        it('rechecks a refusal after matching Availability changes or an AccountChange cursor reset', async () => {
            const scopeKey = 'gu-availability-account';
            let claims = 0;
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => scopeKey,
                post: async url => {
                    if (url !== CLAIM_URL) return { status: 404, data: { error: 'collection_unavailable' } };
                    claims += 1;
                    return { status: 409, data: { error: 'plugin_collection_contract_conflict' } };
                },
            });
            const change = (pluginId: string, cursor: number) => ({
                cursor, kind: 'pluginDomain' as const, entityId: `pluginDomain/${pluginId}/availability`, changedAt: 1,
                hint: { pluginDomain: 'availability', pluginId },
            });
            const refused = async () => {
                await expect(bind().collection(collectionDefinition).get('task-1'))
                    .rejects.toMatchObject({ code: 'plugin_collection_contract_conflict' });
            };
            try {
                await refused();
                publishPluginAccountAvailabilityChanges(scopeKey, [change('example.other', 8)]);
                await refused();
                expect(claims).toBe(1);
                publishPluginAccountAvailabilityChanges(scopeKey, [change(PLUGIN_ID, 9)]);
                await Promise.all([refused(), refused(), refused()]);
                expect(claims).toBe(2);
                publishPluginAccountAvailabilityChanges(scopeKey, [change(PLUGIN_ID, 9), change(PLUGIN_ID, 7)]);
                await refused();
                expect(claims).toBe(2);
                publishPluginAccountCollectionWatchInvalidation({ kind: 'reset', accountScopeKey: scopeKey, changeCursor: 3 });
                await refused();
                expect(claims).toBe(3);
                publishPluginAccountAvailabilityChanges(scopeKey, [change(PLUGIN_ID, 4)]);
                await refused();
                expect(claims).toBe(4);
            } finally {
                retirePluginAccountCollectionWatchScope(scopeKey);
            }
        });

        it('keeps a successful declaration claim across Availability hints and AccountChange cursor resets', async () => {
            const scopeKey = 'successful-claim-account';
            const calls: string[] = [];
            let manifest = declaredManifest;
            let available = true;
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => manifest,
                scopeKey: () => scopeKey,
                post: async (url, body) => {
                    const response = await recordingPost(calls, { status: 200, data: {} }, manifest)(url, body);
                    return url !== CLAIM_URL && !available
                        ? { status: 404, data: { error: 'collection_unavailable' } }
                        : response;
                },
            });
            try {
                const collection = bind().collection(collectionDefinition);
                await expect(collection.get('task-1')).resolves.toBeNull();
                for (const cursor of [1, 2, 3]) {
                    publishPluginAccountAvailabilityChanges(scopeKey, [{
                        cursor, kind: 'pluginDomain', entityId: `pluginDomain/${PLUGIN_ID}/availability`, changedAt: 1,
                        hint: { pluginDomain: 'availability', pluginId: PLUGIN_ID },
                    }]);
                    await expect(collection.get('task-1')).resolves.toBeNull();
                    publishPluginAccountCollectionWatchInvalidation({ kind: 'reset', accountScopeKey: scopeKey, changeCursor: cursor });
                    await expect(collection.get('task-1')).resolves.toBeNull();
                }
                expect(calls.filter(url => url === CLAIM_URL)).toHaveLength(1);
                expect(calls.filter(url => url.endsWith('/v1/plugins/data/get'))).toHaveLength(7);
                available = false;
                await expect(collection.get('task-1')).rejects.toMatchObject({ code: 'collection_unavailable' });
                await expect(collection.put({ id: 'task-1', status: 'open', privateNote: 'new' }, { expectedRevision: 'absent' }))
                    .rejects.toMatchObject({ code: 'collection_unavailable' });
                expect(calls.filter(url => url === CLAIM_URL)).toHaveLength(1);
                expect(calls.filter(url => url.endsWith('/v1/plugins/data/mutate'))).toHaveLength(0);

                available = true;
                manifest = PluginManifestV2Schema.parse({ ...declaredManifest, version: '1.4.1' });
                await expect(bind().collection(collectionDefinition).get('task-1')).resolves.toBeNull();
                expect(calls.filter(url => url === CLAIM_URL)).toHaveLength(2);
            } finally {
                retirePluginAccountCollectionWatchScope(scopeKey);
            }
        });

        it('never claims for a managed portable plugin', async () => {
            const calls: string[] = [];
            const bind = claimingHost({
                resolveReleaseLessDeclaration: () => null,
                scopeKey: () => 'account-a',
                post: recordingPost(calls),
            });

            await bind().collection(collectionDefinition).get('task-1');
            expect(calls).not.toContain(CLAIM_URL);
        });

        it.each(['plain', 'refused', 'retained'] as const)('prepares a populated release-less writer or reports the preparation refusal (%s)', async (variant) => {
          await withTempDir('stored-collection-candidate-', async directory => {
            const preparationRefused = variant === 'refused';
            const retained = variant === 'retained' ? await (async () => {
                const homeId = 'srv_12345678901234567890123456789013';
                const accountId = 'collection-writer';
                const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'writer',
                    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
                const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
                const home = await startReplacedRecoveryHome({ homeId, accountId, account });
                const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
                const config = await import('@/configuration');
                onTestFinished(async () => { env.restore(); config.reloadConfiguration(); await home.close(); });
                env.patch({ HAPPIER_HOME_DIR: directory, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
                    HAPPIER_SERVER_URL: home.origin });
                config.reloadConfiguration();
                const { createResourceDataKey } = await import('@/api/encryption/resourceDataKey');
                const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
                const { readStoredCredentialsForServerId } = await import('@/persistence');
                await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
                    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
                const credentials = (await readStoredCredentialsForServerId(config.configuration.activeServerId))!;
                const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
                const key = await createResourceDataKey({ credentials: original, mode: 'e2ee', suite: 'self', purpose: 'collection' });
                if (key.mode !== 'e2ee') throw new Error('Expected the original Collection resource key');
                const encoded = collectionCodec.encodePluginCollectionLogicalValueV1({ contract: admitted,
                    isValidLogicalValue: (value): value is typeof value => true,
                    value: { id: 'task-1', status: 'open', privateNote: 'retained' }, encryptionMode: 'e2ee',
                    material: null, writePolicy: null, resourceDataKey: key.dataKey, ownerAccountId: accountId, randomBytes: tweetnacl.randomBytes });
                if (encoded.status !== 'encoded') throw new Error('Expected an encrypted Collection row');
                return { accountId, credentials, home, currentness: account.currentness, key, encoded };
            })() : undefined;
            const targetDeclaration = {
                ...contribution,
                schemaVersion: 2,
                readableSchemaVersions: [1, 2],
                migrations: [{ id: 'tasks-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
            };
            const target = normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID, contribution: targetDeclaration });
            const manifest = PluginManifestV2Schema.parse({ ...declaredManifest, contributes: { accountCollections: [targetDeclaration] } });
            const ref = (contract: NormalizedPluginAccountCollectionContractV1) => ({
                pluginId: contract.pluginId, collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest,
            });
            const binding = {
                source: ref(admitted), target: ref(target),
                candidate: { releaseVersion: manifest.version, artifactDigest: `sha256:${'a'.repeat(64)}`, releaseLessManifest: manifest },
            };
            const intent = { pluginId: PLUGIN_ID, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [ref(admitted)], revision: '0' };
            let staged = false;
            let promoted = false;
            let ownerCopy = retained?.key.dataEncryptionKey;
            const requests: string[] = [];
            const bind = claimingHost({
                contracts: [target],
                resolveReleaseLessDeclaration: () => manifest,
                ...(retained ? {
                    readCredentials: async () => retained.credentials,
                    resolveAccountEncryptionCurrentness: async () => retained.currentness,
                    resolveBaseUrl: () => retained.home.origin,
                } : {}),
                ...(preparationRefused ? {} : { resolveReleaseLessCollectionMigrations: async () => ({ tasks: [{
                    ...targetDeclaration.migrations[0]!,
                    migrate: (value: import('@happier-dev/plugin-sdk').JsonValue) => ({ ...value as Record<string, import('@happier-dev/plugin-sdk').JsonValue>, privateNote: 'migrated' }),
                }] }) }),
                scopeKey: () => 'account-a',
                post: async (url, body) => {
                    requests.push(url);
                    const request = JSON.parse(body);
                    if (new URL(url).pathname === new URL(CLAIM_URL).pathname) {
                        if (request.prepare === true) return { status: 200, data: { intent, preparation: [{ source: contribution, binding }] } };
                        if (!staged) return { status: 409, data: { error: 'plugin_intent_writable_collections_not_ready' } };
                        promoted = true;
                        return { status: 200, data: { intent: { ...intent, writableCollections: [ref(target)], revision: '1' } } };
                    }
                    const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
                    const path = new URL(url).pathname;
                    if (retained) {
                        const address = { ownerAccountId: retained.accountId, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, rowId: 'task-1' };
                        if (path === paths.get) {
                            expect(request).toMatchObject({ ...address, readerContext: ref(admitted) });
                            return { status: 200, data: { ...address, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: ownerCopy,
                                row: { rowId: 'task-1', revision: 1, content: retained.encoded.content, projection: { status: 'open' } } } };
                        }
                        if (path === paths.census) {
                            expect(request).toEqual(address);
                            const signedXWingRecipient = retained.currentness.signedXWingRecipient;
                            const recipient = projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding);
                            return { status: 200, data: { ...address, access: 'owner', encryptionMode: 'e2ee',
                                dataEncryptionKey: ownerCopy, callerDataEncryptionKey: ownerCopy,
                                recipients: [{ recipientAccountId: retained.accountId, encryptedDataKey: ownerCopy, signedXWingRecipient,
                                    recipientEd25519Pk: retained.currentness.recipientEd25519Pk,
                                    contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                                    contentPublicKeyFingerprint: recipient.bindingFingerprint, recipientContentPublicKeyFingerprint: null }] } };
                        }
                        if (path === paths.commitKeys) {
                            const commit = PluginCollectionSharingCommitKeysRequestV1Schema.parse(request);
                            expect(commit).toMatchObject({ ...address, expectedDataEncryptionKey: ownerCopy });
                            ownerCopy = commit.recipientKeyEnvelopes[0]!.encryptedDataKey;
                            return { status: 200, data: { appliedRecipientAccountIds: [retained.accountId], skippedRecipientAccountIds: [] } };
                        }
                    }
                    if (url.endsWith('/candidate-preparation/source-page')) return { status: 200, data: { rows: [{
                        rowId: 'task-1', revision: 1,
                        content: retained?.encoded.content ?? { t: 'plain', v: { privateNote: 'retained' } },
                        ...(retained ? { encryptedDataKey: retained.key.dataEncryptionKey } : {}),
                        projection: { status: 'open' }, alreadyStaged: false,
                    }] } };
                    if (url.endsWith('/candidate-preparation/stage')) {
                        if (retained) {
                            expect(ownerCopy).not.toBe(retained.key.dataEncryptionKey);
                            const opened = collectionCodec.decodePluginCollectionLogicalRowV1({
                                contract: target, encryptionMode: 'e2ee', material: null, resourceDataKey: retained.key.dataKey,
                                ownerAccountId: retained.accountId, parseStoredLogicalValue: value => value,
                                row: { rowId: 'task-1', revision: 1, ...request.items[0].target },
                            });
                            expect(opened).toMatchObject({ status: 'decoded', value: { privateNote: 'migrated' } });
                        } else {
                            expect(request.items[0].target.content).toEqual({ t: 'plain', v: { privateNote: 'migrated' } });
                        }
                        expect(promoted).toBe(false);
                        staged = true;
                        return { status: 200, data: { results: [{ status: 'staged' }] } };
                    }
                    if (url.endsWith('/v1/plugins/data/mutate')) return { status: 409, data: { error: 'collection_writer_contract_unavailable' } };
                    return { status: 200, data: { row: null, absenceEpoch: 0 } };
                },
            });
            const collection = bind().collection({ ...collectionDefinition, schemaVersion: 2, readableSchemaVersions: [1, 2], migrations: [{ ...targetDeclaration.migrations[0]!, migrate: (value) => value }] });
            const enrolledHistoryReads = retained?.home.state.historyReads ?? 0;
            await expect(collection.get('task-1')).resolves.toBeNull();
            if (preparationRefused) {
                await expect(collection.put({ id: 'task-1', status: 'open', privateNote: 'pending' }, { expectedRevision: 'absent' }))
                    .rejects.toMatchObject({ code: 'collection_candidate_preparation_invalid' });
                expect(promoted).toBe(false);
                return;
            }
            expect(staged, JSON.stringify(requests)).toBe(true);
            expect(promoted).toBe(true);
            if (retained) expect(retained.home.state.historyReads - enrolledHistoryReads).toBe(1);
          });
        });

        it('says why a save had no writer when the claim before it could not reach Home', async () => {
            const collection = claimingHost({
                resolveReleaseLessDeclaration: () => declaredManifest,
                scopeKey: () => 'account-a',
                post: async (url) => url === CLAIM_URL
                    ? { status: 503, data: {} }
                    : url.endsWith('/v1/plugins/data/mutate')
                        ? { status: 409, data: { error: 'collection_writer_contract_unavailable' } }
                        : { status: 200, data: { row: null, absenceEpoch: 0 } },
            })().collection(collectionDefinition);
            await expect(collection.put({ id: 'task-1', status: 'open', privateNote: 'pending' }, { expectedRevision: 'absent' }))
                .rejects.toMatchObject({ code: 'plugin_account_storage_unavailable', retryable: true });
        });
    });

    it('observes Collection absence immediately before an absent create and stamps that exact epoch', async () => {
        const calls: HttpCall[] = [];
        const account = bindHost({
            get: async (url) => url.endsWith('/v1/plugins/data/get')
                ? { status: 200, data: { row: null, absenceEpoch: 17 } }
                : { status: 200, data: { mode: 'plain', updatedAt: 1 } },
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return {
                    status: 200,
                    data: {
                        status: 'updated',
                        results: [{ rowId: 'task-epoch', revision: 1, deleted: false }],
                        changeCursor: 1,
                    },
                };
            },
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-epoch',
            status: 'open',
            privateNote: 'new row',
        }, { expectedRevision: 'absent' })).resolves.toMatchObject({
            rowId: 'task-epoch',
            revision: 1,
        });

        expect(calls).toEqual([{
            url: 'https://data.example.test/v1/plugins/data/mutate',
            body: expect.objectContaining({
                operations: [expect.objectContaining({
                    rowId: 'task-epoch',
                    expectedRevision: 'absent',
                    expectedAbsenceEpoch: 17,
                })],
            }),
        }]);
    });

    it('replays a response-lost exact forget as the same single idempotent request', async () => {
        let forgetAttempts = 0;
        const calls: HttpCall[] = [];
        const account = bindHost({
            get: async (url) => {
                if (url.endsWith('/v1/plugins/data/get')) {
                    throw new Error('Retention forget read Collection currentness');
                }
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            },
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                if (!url.endsWith('/v1/plugins/data/forget')) {
                    throw new Error(`Unexpected Collection mutation: ${url}`);
                }
                forgetAttempts += 1;
                // The server committed the exact delete but the response did
                // not reach this client. A later exact retry must use the
                // server's idempotent historical-identity result, never write.
                if (forgetAttempts === 1) throw new Error('response lost after commit');
                return { status: 200, data: { status: 'forgotten' } };
            },
        });
        const collection = account.collection(collectionDefinition);

        await expect(collection.forget('task-retained', { expectedRevision: 4 })).rejects.toMatchObject({
            code: 'plugin_collection_outcome_unknown',
            retryable: false,
        } satisfies Partial<PluginError>);
        await expect(collection.forget('task-retained', { expectedRevision: 4 })).resolves.toEqual({
            rowId: 'task-retained',
            forgotten: true,
        });
        expect(calls.map(({ body }) => body)).toEqual([
            {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: expect.any(Object),
                rowId: 'task-retained',
                expectedRevision: 4,
            },
            {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: expect.any(Object),
                rowId: 'task-retained',
                expectedRevision: 4,
            },
        ]);
    });

    it('reports one exact-revision forget conflict rather than re-reading a row a direct read cannot show', async () => {
        const post = vi.fn(async () => ({ status: 200, data: { status: 'conflict' } }));
        const account = bindHost({
            // A newer tombstone is invisible to the direct reader, so a
            // freshness read can never resolve this conflict: retrying it would
            // never terminate. The exact-revision answer is final.
            get: async (url) => {
                if (url.endsWith('/v1/plugins/data/get')) {
                    throw new Error('Retention forget read Collection currentness');
                }
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            },
            post,
        });

        await expect(account.collection(collectionDefinition).forget('task-recreated', {
            expectedRevision: 4,
        })).rejects.toMatchObject({
            code: 'plugin_collection_conflict',
        } satisfies Partial<PluginError>);
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('atomically retires an exact live row through the Collection owner', async () => {
        const post = vi.fn(async () => ({ status: 200, data: { status: 'forgotten' } }));
        const bindRetentionHost = () => bindHost({
            get: async (url) => {
                if (url.endsWith('/v1/plugins/data/get')) {
                    throw new Error('Retention forget read Collection currentness');
                }
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            },
            post,
        });

        await expect(bindRetentionHost().collection(collectionDefinition).forget('task-live', {
            expectedRevision: 4,
        })).resolves.toEqual({ rowId: 'task-live', forgotten: true });
        expect(post).toHaveBeenCalledTimes(1);

        await expect(bindRetentionHost().collection(collectionDefinition).forget('task-deleted', {
            expectedRevision: 4,
        })).resolves.toEqual({ rowId: 'task-deleted', forgotten: true });
    });

    it('propagates cancellation before a Collection forget can read or mutate', async () => {
        const get = vi.fn(async () => ({ status: 200, data: { row: null, absenceEpoch: 0 } }));
        const post = vi.fn(async () => ({ status: 200, data: { status: 'forgotten' } }));
        const account = bindHost({ get, post });
        const controller = new AbortController();
        controller.abort();

        await expect(account.collection(collectionDefinition).forget('task-cancelled', {
            expectedRevision: 4,
            signal: controller.signal,
        })).rejects.toMatchObject({
            code: 'plugin_collection_cancelled',
        } satisfies Partial<PluginError>);
        expect(get).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('serializes a live-row batch assertion without turning it into a write', async () => {
        const calls: HttpCall[] = [];
        const account = bindHost({
            post: async (url, body) => {
                calls.push({ url, body: JSON.parse(body) });
                return {
                    status: 200,
                    data: {
                        status: 'updated',
                        results: [{ rowId: 'task-written', revision: 1, deleted: false }],
                        changeCursor: 13,
                    },
                };
            },
        });

        await expect(account.collection(collectionDefinition).batch([
            { kind: 'assert', rowId: 'task-current', expectedRevision: 3 },
            {
                kind: 'put',
                value: { id: 'task-written', status: 'open', privateNote: 'write only this row' },
                expectedRevision: 'absent',
            },
        ])).resolves.toEqual({
            status: 'updated',
            results: [{ rowId: 'task-written', revision: 1, deleted: false }],
            changeCursor: 13,
        });

        expect(calls).toEqual([{
            url: 'https://data.example.test/v1/plugins/data/mutate',
            body: {
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                writerContext: {
                    schemaVersion: admitted.schemaVersion,
                    contractDigest: admitted.contractDigest,
                },
                operations: [
                    { kind: 'assert', rowId: 'task-current', expectedRevision: 3 },
                    {
                        kind: 'put',
                        rowId: 'task-written',
                        expectedRevision: 'absent',
                        expectedAbsenceEpoch: 0,
                        content: { t: 'plain', v: { privateNote: 'write only this row' } },
                        projection: { status: 'open' },
                    },
                ],
            },
        }]);
    });

    it('observes an intrinsic exact row through real AccountChange fanout without unrelated reads', async () => {
        retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        const definitions = Array.from({ length: 16 }, (_, index) => ({ ...collectionDefinition, id: `tasks-${index}` }));
        const contracts = definitions.map(definition => normalizePluginAccountCollectionContractV1({
            pluginId: PLUGIN_ID, contribution: { ...definition, migrations: [] },
        }));
        const calls: HttpCall[] = [];
        const abort = new AbortController();
        const host = createAccountPluginDataStorageHost({
            contracts, readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY, resolveBaseUrl: () => 'https://data.example.test',
            resolveAccountEncryptionCurrentness: async () => currentnessFor(plainCredentials),
            http: {
                get: async () => { throw new Error('Unexpected GET transport'); },
                post: async (url, body) => {
                    calls.push({ url, body: JSON.parse(body) });
                    return { status: 200, data: { row: null, absenceEpoch: 0 } };
                },
            },
        });
        const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal: abort.signal, isOccurrenceCurrent: () => true });
        if (!account) throw new Error('Expected Account Data binding');
        const invalidations: unknown[] = [];
        const reads: Promise<unknown>[] = [];
        const watchers = definitions.flatMap(definition => [1, 2].map(index => {
            const collection = account.collection(definition);
            const rowId = `task-${index}`;
            return collection.watch({ kind: 'row', rowId }, change => {
                invalidations.push(change);
                const read = collection.get(rowId);
                void read.catch(() => undefined);
                reads.push(read);
            });
        }));
        const contract = contracts[0]!;
        const publish = (cursor: number, rowIds: string[]) => {
            const [hint] = readPluginAccountCollectionWatchInvalidations([{
                cursor, kind: 'pluginDomain', entityId: `pluginDomain/${PLUGIN_ID}/data-collection/${contract.collectionId}`, changedAt: cursor,
                hint: { pluginDomain: 'dataCollection', pluginId: PLUGIN_ID, collectionId: contract.collectionId,
                    contractDigest: contract.contractDigest, revision: cursor, rowIds },
            }]);
            if (!hint) throw new Error('Expected admitted Collection hint');
            publishPluginAccountCollectionWatchInvalidation({ accountScopeKey: ACCOUNT_SCOPE_KEY, ...hint });
        };
        try {
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            await vi.advanceTimersByTimeAsync(180_000);
            expect(calls).toEqual([]);
            for (let cursor = 1; cursor <= 1_000; cursor++) publish(cursor, [`unrelated-${cursor}`]);
            await Promise.resolve();
            expect(invalidations).toEqual([]);
            expect(calls).toEqual([]);
            publish(1_001, ['task-1']);
            await Promise.resolve();
            await expect(Promise.all(reads)).resolves.toEqual([null]);
            expect(invalidations).toEqual([{ kind: 'changed', changeCursor: 1_001, rowIds: ['task-1'] }]);
            expect(calls).toEqual([{ url: 'https://data.example.test/v1/plugins/data/get',
                body: expect.objectContaining({ pluginId: PLUGIN_ID, collectionId: contract.collectionId, rowId: 'task-1' }) }]);
            expect(() => account.collection(definitions[0]!).watch({ kind: 'row', rowId: '' }, () => undefined)).toThrow();
            abort.abort();
            publish(1_002, ['task-1']);
            await Promise.resolve();
            expect(invalidations).toHaveLength(1);
            expect(calls).toHaveLength(1);
        } finally {
            for (const watcher of watchers) watcher.dispose();
            abort.abort();
            await Promise.allSettled(reads);
            retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
            vi.useRealTimers();
        }
    });

    it('observes an exact Collection row with the requester Session Account instead of the installed Account', async () => {
        const { AccountSettingsSchema } = await import('@happier-dev/protocol');
        const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
        const { resolveAccountSettingsScopeKeyForToken } = await import('@/settings/accountSettings/accountSettingsScopeKey');
        const channel = await createRequesterCurrentnessSocketHarness();
        const accountId = 'collection-requester';
        const credentials = { ...plainCredentials,
            token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
        const lifetime = new AbortController();
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://installed.example.test',
        });
        const observed = vi.fn();
        const sessionAccount = createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl: channel.serverUrl, isCurrent: async () => true,
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
                loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), settingsSecretsReadKeys: [] },
        });
        const bind = (id: string) => host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1',
            signal: lifetime.signal, isOccurrenceCurrent: () => true,
            requester: { accountId: id, agentCaller: true, sessionAccount },
        })!.collection(collectionDefinition);
        const connected = new Promise<import('socket.io').Socket>(resolve => channel.server.once('connection', resolve));
        try {
            const subscription = bind(accountId).watch({ kind: 'row', rowId: 'task-1' }, observed);
            const peer = await connected;
            expect(peer.handshake.auth.token).toBe(credentials.token);
            const publish = (cursor: number, hint: { rowIds: string[] } | { full: true }) => new Promise<void>(resolve => {
                peer.emit('update', { id: `change-${cursor}`, seq: cursor, createdAt: cursor,
                    body: { t: 'account-change', rows: { v: 1, after: cursor - 1, page: { full: false, nextCursor: cursor,
                        changes: [{ cursor, kind: 'pluginDomain', changedAt: cursor, entityId: `pluginDomain/${PLUGIN_ID}/data-collection/${COLLECTION_ID}`,
                            hint: { pluginDomain: 'dataCollection', pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                                contractDigest: admitted.contractDigest, revision: cursor, ...hint } }] } } },
                });
                peer.emit('fx56-delivered', resolve);
            });
            expect(observed).toHaveBeenCalledTimes(0);
            await publish(1, { rowIds: ['task-2'] });
            expect(observed).toHaveBeenCalledTimes(0);
            await publish(2, { rowIds: ['task-1'] });
            expect(observed.mock.calls).toEqual([[{ kind: 'changed', changeCursor: 2, rowIds: ['task-1'] }]]);
            await publish(3, { full: true });
            expect(observed.mock.calls).toEqual([
                [{ kind: 'changed', changeCursor: 2, rowIds: ['task-1'] }],
                [{ kind: 'reset', changeCursor: 3 }],
            ]);
            expect(() => bind('different-account').watch({ kind: 'row', rowId: 'task-1' }, observed)).toThrow(
                expect.objectContaining({ code: 'plugin_account_storage_unavailable' }),
            );
            expect(channel.clients).toHaveLength(1);
            subscription.dispose();
        } finally {
            lifetime.abort();
            await channel.close();
        }
    });

    it.each(['first', 'renewed'] as const)('names the missing key when an encrypted person with a %s key uses somebody else\'s computer', async key => {
        const { AccountSettingsSchema } = await import('@happier-dev/protocol');
        const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
        const { resolveAccountSettingsScopeKeyForToken } = await import('@/settings/accountSettings/accountSettingsScopeKey');
        const accountId = 'encrypted-guest';
        // Their sign-in may be used on this computer; their encryption key never reaches it.
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            encryption: null } satisfies StoredCredentials;
        const current = currentnessFor(encryptedCredentials);
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: key === 'first' ? current
            : { ...current, version: 2, rotatedContentKeyFingerprint: current.contentKeyFingerprint } });
        const lifetime = new AbortController();
        const post = vi.fn(async () => ({ status: 200, data: {} }));
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => encryptedCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://installed.example.test', http: { get: post, post },
        });
        const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal: lifetime.signal, isOccurrenceCurrent: () => true,
            requester: { accountId, sessionAccount: createInvocationSavedSecretOperationContextV1({
                credentials, serverHttpBaseUrl: 'https://data.example.test', isCurrent: async () => true,
                snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
                    scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), settingsSecretsReadKeys: [] },
            }) },
        });
        if (!account) throw new Error('Expected Account Data host binding');
        try {
            for (const use of [
                () => account.kv.get('capture'),
                () => account.kv.set('capture', true, { expectedVersion: 'absent' }),
                () => account.collection(collectionDefinition).get('task-1'),
            ]) await expect(use()).rejects.toMatchObject({ code: 'requester_account_material_unavailable', retryable: false });
            expect(post).not.toHaveBeenCalled();
        } finally {
            lifetime.abort();
            get.mockRestore();
        }
    });

    it('reads and changes only what the person\'s own App sent along to a computer without their key', async () => {
        const accountId = 'encrypted-guest';
        const unexpected = vi.fn(async (): Promise<never> => { throw new Error('Nothing is asked of the Home'); });
        const lifetime = new AbortController();
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => encryptedCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://installed.example.test', http: { get: unexpected, post: unexpected },
        });
        const sent = { pluginId: PLUGIN_ID, kv: [
            { key: 'capture', entry: { version: 4, value: false } }, { key: 'never-saved', entry: null }] };
        const bind = (pluginData: typeof sent[]) => {
            const authorization = { binding: { accountId, custodianAccountId: 'installed' }, requesterAccountProjection: {
                [requesterActionContext]: { savedSecretOperationContext: {}, credentials: plainCredentials, serverHttpBaseUrl: 'https://data.example.test',
                    invocation: { requesterPolicy: { pluginData } } } } };
            const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal: lifetime.signal, isOccurrenceCurrent: () => true,
                requester: { accountId, approvalContext: { externalActionExecutionAuthorization: authorization } as never } });
            if (!account) throw new Error('Expected Account Data host binding');
            return account;
        };
        try {
            const account = bind([{ ...sent, pluginId: 'example.other', kv: [{ key: 'theirs', entry: null }] }, sent]);
            expect(await account.kv.get('capture')).toEqual({ version: 4, value: false });
            expect(await account.kv.get('never-saved')).toBeNull();
            await account.kv.transaction(async tx => {
                const saved = await tx.get('capture');
                await tx.set('capture', true, { expectedVersion: saved?.version ?? 'absent' });
            });
            // A second binding of the same request, such as a watched page that reads again.
            expect(await bind([sent]).kv.get('capture')).toEqual({ version: 5, value: true });
            expect(readRequestPluginChangesV1([sent])).toEqual([
                { pluginId: PLUGIN_ID, kv: [{ key: 'capture', sentVersion: 4, entry: { version: 5, value: true } }] }]);
            await expect(account.kv.set('capture', false, { expectedVersion: 4 })).rejects.toMatchObject({ code: 'plugin_account_kv_conflict' });
            for (const use of [
                () => account.kv.get('not-sent'),
                () => account.kv.set('not-sent', true, { expectedVersion: 'absent' }),
                () => account.kv.get('theirs'),
                () => account.kv.list(),
            ]) await expect(use()).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
            expect(unexpected).not.toHaveBeenCalled();
        } finally { lifetime.abort(); }
    });

    it('reads, changes and removes only the rows that came along to a computer without the person\'s key', async () => {
        const accountId = 'encrypted-guest';
        const lifetime = new AbortController();
        const post = vi.fn(async (): Promise<never> => { throw new Error('Nothing is asked of the Home'); });
        const host = createAccountPluginDataStorageHost({
            contracts: [admitted], readCredentials: async () => encryptedCredentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://installed.example.test',
            http: { get: async () => ({ status: 200, data: currentnessFor(encryptedCredentials) }), post },
        });
        const task = (id: string, privateNote: string) => ({ id, status: 'open' as const, privateNote });
        const shared = { collectionId: COLLECTION_ID, rowId: 'task-1', ownerAccountId: 'colleague' };
        const sent = { pluginId: PLUGIN_ID, kv: [], rows: [
            { collectionId: COLLECTION_ID, rowId: 'task-1', entry: { revision: 4, value: task('task-1', 'mine') } },
            { collectionId: COLLECTION_ID, rowId: 'task-2', entry: null },
            { ...shared, entry: { revision: 9, value: task('task-1', 'theirs'), access: 'view' as const } }] };
        const authorization = { binding: { accountId, custodianAccountId: 'installed' }, requesterAccountProjection: {
            [requesterActionContext]: { savedSecretOperationContext: {}, credentials: plainCredentials, serverHttpBaseUrl: 'https://data.example.test',
                resolveEncryption: async () => currentnessFor(encryptedCredentials), invocation: { requesterPolicy: { pluginData: [sent] } } } } };
        const collection = host.bind({ pluginId: PLUGIN_ID, occurrenceId: '1', signal: lifetime.signal, isOccurrenceCurrent: () => true,
            requester: { accountId, approvalContext: { externalActionExecutionAuthorization: authorization } as never } })!.collection(collectionDefinition);
        try {
            expect(await collection.get('task-1')).toEqual({ rowId: 'task-1', revision: 4, value: task('task-1', 'mine') });
            expect(await collection.get('task-2')).toBeNull();
            expect(await collection.sharing.get({ ownerAccountId: 'colleague', rowId: 'task-1' }))
                .toEqual({ rowId: 'task-1', revision: 9, value: task('task-1', 'theirs'), ownerAccountId: 'colleague', access: 'view' });
            expect(await collection.put(task('task-2', 'new'), { expectedRevision: 'absent' })).toMatchObject({ rowId: 'task-2', value: task('task-2', 'new') });
            await expect(collection.put(task('task-1', 'late'), { expectedRevision: 3 })).rejects.toMatchObject({ code: 'plugin_collection_conflict' });
            await expect(collection.put({ ...task('task-1', 'x'), status: 'unknown' as 'open' }, { expectedRevision: 4 }))
                .rejects.toMatchObject({ code: 'plugin_collection_invalid_value' });
            expect(await collection.delete('task-1', { expectedRevision: 4 })).toMatchObject({ rowId: 'task-1', deleted: true });
            expect(await collection.forget('task-1', { expectedRevision: 5 })).toEqual({ rowId: 'task-1', forgotten: true });
            expect(await collection.get('task-1')).toBeNull();
            expect(readRequestPluginChangesV1([sent])).toEqual([{ pluginId: PLUGIN_ID, kv: [], rows: [
                { collectionId: COLLECTION_ID, rowId: 'task-2', sentRevision: null, value: task('task-2', 'new') },
                { collectionId: COLLECTION_ID, rowId: 'task-1', sentRevision: 4, value: null }] }]);
            for (const use of [
                () => collection.get('not-sent'),
                () => collection.put(task('not-sent', 'x'), { expectedRevision: 'absent' }),
                () => collection.delete('not-sent', { expectedRevision: 1 }),
                () => collection.query({ index: 'by-status', prefix: ['open'], order: 'asc' }),
                () => collection.sharing.get({ ownerAccountId: 'colleague', rowId: 'task-2' }),
                () => collection.sharing.listGrants('task-1'),
            ]) await expect(use()).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
            expect(post).not.toHaveBeenCalled();
        } finally { lifetime.abort(); }
    });

    it('delivers row IDs for exact Collection changes and a reset when coalescing loses earlier IDs', async () => {
        retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        const account = bindHost({ post: async () => { throw new Error('Unexpected mutation'); } });
        const invalidations: unknown[] = [];
        const watcher = account.collection(collectionDefinition).watch({ kind: 'collection' }, notice => invalidations.push(notice));
        const publish = (cursor: number, rowId: string) => {
            const [hint] = readPluginAccountCollectionWatchInvalidations([{
                cursor, kind: 'pluginDomain', entityId: `pluginDomain/${PLUGIN_ID}/data-collection/${COLLECTION_ID}`, changedAt: cursor,
                hint: { pluginDomain: 'dataCollection', pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                    contractDigest: admitted.contractDigest, revision: cursor, rowIds: [rowId] },
            }]);
            if (!hint) throw new Error('Expected admitted Collection hint');
            publishPluginAccountCollectionWatchInvalidation({ accountScopeKey: ACCOUNT_SCOPE_KEY, ...hint });
        };
        try {
            publish(1, 'task-1');
            await Promise.resolve();
            expect(invalidations).toEqual([{ kind: 'changed', changeCursor: 1, rowIds: ['task-1'] }]);

            publish(2, 'task-2');
            publish(3, 'task-3');
            await Promise.resolve();
            expect(invalidations.at(-1)).toEqual({ kind: 'reset', changeCursor: 3 });
        } finally {
            watcher.dispose();
            retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        }
    });

    it('does not lose an exact row notice while asynchronous occurrence admission is pending', async () => {
        retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        let admit!: (current: boolean) => void;
        const admission = new Promise<boolean>(resolve => { admit = resolve; });
        const account = bindHost({ post: async () => { throw new Error('Unexpected mutation'); },
            isOccurrenceCurrent: () => admission });
        const invalidations: unknown[] = [];
        const watcher = account.collection(collectionDefinition).watch({ kind: 'row', rowId: 'task-1' },
            change => invalidations.push(change));
        try {
            const [hint] = readPluginAccountCollectionWatchInvalidations([{
                cursor: 1, kind: 'pluginDomain', entityId: `pluginDomain/${PLUGIN_ID}/data-collection/${COLLECTION_ID}`, changedAt: 1,
                hint: { pluginDomain: 'dataCollection', pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
                    contractDigest: admitted.contractDigest, revision: 1, rowIds: ['task-1'] },
            }]);
            if (!hint) throw new Error('Expected admitted Collection hint');
            publishPluginAccountCollectionWatchInvalidation({ accountScopeKey: ACCOUNT_SCOPE_KEY, ...hint });
            await Promise.resolve();
            expect(invalidations).toEqual([]);
            admit(true);
            await vi.waitFor(() => expect(invalidations).toEqual([{ kind: 'changed', changeCursor: 1, rowIds: ['task-1'] }]));
        } finally {
            watcher.dispose();
            retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        }
    });

    it.each(['deny', 'abort'] as const)('withholds pending row callbacks after %s without reads or network registration', async outcome => {
        retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        let admit!: (current: boolean) => void;
        const admission = new Promise<boolean>(resolve => { admit = resolve; });
        const abort = new AbortController();
        const get = vi.fn(async () => { throw new Error('Unexpected read'); });
        const post = vi.fn(async () => { throw new Error('Unexpected mutation'); });
        const account = bindHost({ get, post, signal: abort.signal, isOccurrenceCurrent: () => admission });
        const listener = vi.fn();
        const watcher = account.collection(collectionDefinition).watch({ kind: 'row', rowId: 'task-1' }, listener);
        try {
            publishPluginAccountCollectionWatchInvalidation({ accountScopeKey: ACCOUNT_SCOPE_KEY, kind: 'collection',
                pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, contractDigest: admitted.contractDigest,
                rowIds: ['task-1'], changeCursor: 1 });
            await Promise.resolve();
            if (outcome === 'abort') abort.abort();
            admit(outcome !== 'deny');
            await admission;
            await Promise.resolve();
            await Promise.resolve();
            expect(listener).not.toHaveBeenCalled();
            expect(get).not.toHaveBeenCalled();
            expect(post).not.toHaveBeenCalled();
        } finally {
            watcher.dispose();
            retirePluginAccountCollectionWatchScope(ACCOUNT_SCOPE_KEY);
        }
    });

    it('uses the dedicated Collection cipher domain and only wakes the matching admitted collection', async () => {
        const changeSubscription: {
            listener: ((hint: PluginAccountCollectionWatchInvalidation) => void) | null;
        } = { listener: null };
        const post = vi.fn(async (_url: string, _body: string) => ({
            status: 200,
            data: {
                status: 'updated',
                results: [{ rowId: 'task-2', revision: 1, deleted: false }],
                changeCursor: 13,
            },
        }));
        const account = bindHost({
            credentials: encryptedCredentials,
            post,
            randomBytes: (length) => new Uint8Array(length).fill(3),
            subscribeChanges(_subscription, listener) {
                changeSubscription.listener = listener;
                return () => { changeSubscription.listener = null; };
            },
        });
        const collection = account.collection(collectionDefinition);
        const invalidations: unknown[] = [];
        const watcher = collection.watch({ kind: 'collection' }, (invalidation) => invalidations.push(invalidation));

        await collection.put({
            id: 'task-2',
            status: 'closed',
            privateNote: 'encrypted private field',
        }, { expectedRevision: 'absent' });

        const request = JSON.parse(post.mock.calls[0]?.[1] ?? 'null') as Readonly<{ operations: readonly Readonly<{
            content: Readonly<{ t: string; c?: string }>;
        }>[] }>;
        const ciphertext = request.operations[0]?.content.c;
        expect(ciphertext).toEqual(expect.any(String));
        expect(openPluginCollectionPrivatePayloadV1({
            material: { type: 'dataKey', machineKey: encryptedCredentials.encryption.machineKey },
            ciphertext: ciphertext!,
        })).toEqual({ privateNote: 'encrypted private field' });

        const emitChange = changeSubscription.listener;
        if (!emitChange) throw new Error('Expected AccountChange subscription');
        emitChange({
            accountScopeKey: ACCOUNT_SCOPE_KEY,
            kind: 'collection',
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            contractDigest: admitted.contractDigest,
            changeCursor: 17,
            rowIds: ['task-2'],
        });
        emitChange({
            accountScopeKey: ACCOUNT_SCOPE_KEY,
            kind: 'collection',
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            contractDigest: 'A'.repeat(43),
            changeCursor: 18,
        });
        emitChange({ accountScopeKey: ACCOUNT_SCOPE_KEY, kind: 'reset', changeCursor: 19 });
        watcher.dispose();

        expect(invalidations).toEqual([
            { kind: 'changed', changeCursor: 17, rowIds: ['task-2'] },
            { kind: 'reset', changeCursor: 19 },
        ]);
    });

    it('preserves only the bounded relation-resolution continuation on a restricted delete', async () => {
        const account = bindHost({
            post: async () => ({
                status: 409,
                data: {
                    error: 'collection_relation_restricted',
                    dependentCount: 1,
                    continuation: {
                        pluginId: PLUGIN_ID,
                        collectionId: COLLECTION_ID,
                        relationId: 'project',
                        target: { collectionId: 'projects', rowId: 'project-1' },
                        query: {
                            indexId: 'by-status',
                            prefix: ['project-1'],
                            order: 'asc',
                            limit: 200,
                        },
                    },
                },
            }),
        });

        await expect(account.collection(collectionDefinition).delete('task-1', {
            expectedRevision: 1,
        })).rejects.toMatchObject({
            code: 'collection_relation_restricted',
            details: {
                dependentCount: 1,
                continuation: {
                    pluginId: PLUGIN_ID,
                    collectionId: COLLECTION_ID,
                    relationId: 'project',
                    target: { collectionId: 'projects', rowId: 'project-1' },
                    query: {
                        indexId: 'by-status',
                        prefix: ['project-1'],
                        order: 'asc',
                        limit: 200,
                    },
                },
            },
        } satisfies Partial<PluginError>);
    });

    it('rejects a known-over-limit Collection batch before issuing its mutation request', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: {
                status: 'updated',
                results: [
                    { rowId: 'task-1', revision: 1, deleted: false },
                    { rowId: 'task-2', revision: 1, deleted: false },
                ],
                changeCursor: 1,
            },
        }));
        const account = bindHost({
            post,
            resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: {
                        pluginDataCollections: {
                            maxRowEncodedBytes: 512 * 1024,
                            maxBatchBytes: 1024 * 1024,
                            maxBatchRows: 1,
                            maxAccountRows: 100,
                            maxAccountBytes: 2 * 1024 * 1024,
                        },
                    },
                }),
            }),
        });

        await expect(account.collection(collectionDefinition).batch([
            {
                kind: 'put',
                value: { id: 'task-1', status: 'open', privateNote: 'first private note' },
                expectedRevision: 'absent',
            },
            {
                kind: 'put',
                value: { id: 'task-2', status: 'open', privateNote: 'second private note' },
                expectedRevision: 'absent',
            },
        ])).rejects.toMatchObject({
            code: 'collection_quota_incompatible',
            details: { dimension: 'maxBatchRows', effectiveMaximum: 1 },
        } satisfies Partial<PluginError>);
        expect(post).not.toHaveBeenCalled();
    });

    it('uses the parsed mutation request bytes for known batch-byte preflight', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: {
                status: 'updated',
                results: [{ rowId: 'task-1', revision: 1, deleted: false }],
                changeCursor: 1,
            },
        }));
        const account = bindHost({
            post,
            resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: {
                        pluginDataCollections: {
                            maxRowEncodedBytes: 1,
                            maxBatchBytes: 1,
                            maxBatchRows: 100,
                            maxAccountRows: 100,
                            maxAccountBytes: 1,
                        },
                    },
                }),
            }),
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'private',
        }, { expectedRevision: 'absent' })).rejects.toMatchObject({
            code: 'collection_quota_incompatible',
            details: { dimension: 'maxBatchBytes', effectiveMaximum: 1 },
        } satisfies Partial<PluginError>);
        expect(post).not.toHaveBeenCalled();
    });

    it('reports the deployment-effective Collection limits a plugin must plan against', async () => {
        const account = bindHost({
            post: async () => {
                throw new Error('Reading Collection limits must not issue a request');
            },
            resolveServerFeaturesSnapshot: () => ({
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
            }),
        });

        await expect(account.collection(collectionDefinition).limits()).resolves.toEqual({
            maxRowEncodedBytes: 256 * 1024,
            maxRows: 5_000,
            maxCollectionEncodedBytes: 64 * 1024 * 1024,
            maxBatchBytes: 4 * 1024 * 1024,
            maxBatchRows: 40,
            maxAccountRows: 5_000,
            maxAccountBytes: 64 * 1024 * 1024,
            basis: 'deployment',
        });
    });

    it('narrows the deployment Collection limits by the admitted contract quota', async () => {
        const quotaAdmitted = normalizePluginAccountCollectionContractV1({
            pluginId: PLUGIN_ID,
            contribution: {
                ...contribution,
                quota: { maxRows: 250, maxRowEncodedBytes: 32 * 1024 },
            },
        });
        const account = bindHost({
            contracts: [quotaAdmitted],
            post: async () => {
                throw new Error('Reading Collection limits must not issue a request');
            },
            resolveServerFeaturesSnapshot: () => ({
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
            }),
        });

        await expect(account.collection({
            ...collectionDefinition,
            quota: { maxRows: 250, maxRowEncodedBytes: 32 * 1024 },
        }).limits()).resolves.toMatchObject({
            maxRowEncodedBytes: 32 * 1024,
            maxRows: 250,
            maxAccountRows: 5_000,
            maxBatchRows: 40,
            basis: 'deployment',
        });
    });

    it('falls back to the shipped deployment policy when no capability is published', async () => {
        const account = bindHost({
            post: async () => {
                throw new Error('Reading Collection limits must not issue a request');
            },
            resolveServerFeaturesSnapshot: () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
        });

        await expect(account.collection(collectionDefinition).limits()).resolves.toEqual({
            ...PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
            maxRows: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountRows,
            maxCollectionEncodedBytes: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountBytes,
            basis: 'default',
        });
    });

    it.each([plainCredentials, encryptedCredentials])('reports oversize private envelopes without a write ($token)', async (credentials) => {
        const maximum = PLUGIN_COLLECTION_LIMITS_V1.maximumPrivateEnvelopeEncodedBytes;
        const definition = { ...collectionDefinition, schema: { ...collectionDefinition.schema,
            properties: { ...collectionDefinition.schema.properties, privateNote: { type: 'string' as const } },
        } };
        const post = vi.fn(async () => { throw new Error('Oversize data must never be sent'); });
        const account = bindHost({ credentials, post, contracts: [normalizePluginAccountCollectionContractV1({
            pluginId: PLUGIN_ID, contribution: { ...definition, migrations: [] },
        })] });
        const collection = account.collection(definition);
        const operations = [{ kind: 'put' as const, expectedRevision: 1,
            value: { id: 'oversize', status: 'open' as const, privateNote: 'é'.repeat(maximum / 2) } }];
        const expected = { code: 'collection_quota_incompatible', retryable: false,
            details: { dimension: 'maxRowEncodedBytes', effectiveMaximum: maximum } };
        await expect(collection.measureBatch(operations)).rejects.toMatchObject(expected);
        await expect(collection.batch(operations)).rejects.toMatchObject(expected);
        await expect(collection.put(operations[0]!.value, { expectedRevision: 1 })).rejects.toMatchObject(expected);
        expect(post).not.toHaveBeenCalled();
    });

    it('measures a candidate batch through the same sealed request the mutation sends', async () => {
        const sentRequests: unknown[] = [];
        const account = bindHost({
            credentials: encryptedCredentials,
            post: async (_url, body) => {
                sentRequests.push(JSON.parse(body));
                return {
                    status: 200,
                    data: {
                        status: 'updated',
                        results: [
                            { rowId: 'task-1', revision: 1, deleted: false },
                            { rowId: 'task-2', revision: 1, deleted: false },
                        ],
                        changeCursor: 1,
                    },
                };
            },
        });
        const collection = account.collection(collectionDefinition);
        const operations = [
            {
                kind: 'put' as const,
                value: { id: 'task-1', status: 'open' as const, privateNote: 'a'.repeat(8) },
                expectedRevision: 'absent' as const,
            },
            {
                kind: 'put' as const,
                value: { id: 'task-2', status: 'open' as const, privateNote: 'b'.repeat(250) },
                expectedRevision: 'absent' as const,
            },
        ];

        const measurement = await collection.measureBatch(operations);
        await collection.batch(operations);

        expect(measurement.operationEncodedBytes).toHaveLength(2);
        // The second row's private payload is far larger, and only a real seal
        // of the real envelope can show that on the wire.
        expect(measurement.operationEncodedBytes[1]!).toBeGreaterThan(
            measurement.operationEncodedBytes[0]! + 240,
        );
        const sentRequest = PluginCollectionMutationRequestV1Schema.parse(sentRequests[0]);
        expect(
            measurement.overheadEncodedBytes
            + measurement.operationEncodedBytes.reduce((total, bytes) => total + bytes, 0)
            - 1,
        ).toBe(measurePluginCollectionMutationRequestEncodedBytesV1(sentRequest));
    });

    it('measures more candidate operations than one atomic batch may carry', async () => {
        const account = bindHost({
            credentials: encryptedCredentials,
            post: async () => {
                throw new Error('Measuring a candidate batch must not issue a request');
            },
        });
        const operations = Array.from({ length: 256 }, (_, index) => ({
            kind: 'put' as const,
            value: {
                id: `task-${String(index).padStart(3, '0')}`,
                status: 'open' as const,
                privateNote: 'n'.repeat(120),
            },
            expectedRevision: 'absent' as const,
        }));

        const measurement = await account.collection(collectionDefinition).measureBatch(operations);

        expect(measurement.operationEncodedBytes).toHaveLength(256);
        expect(measurement.operationEncodedBytes.every((bytes) => bytes > 0)).toBe(true);
        expect(measurement.overheadEncodedBytes).toBeGreaterThan(0);
    });

    it('continues sending a Collection batch when no known server capability can reject it', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: {
                status: 'updated',
                results: [
                    { rowId: 'task-1', revision: 1, deleted: false },
                    { rowId: 'task-2', revision: 1, deleted: false },
                ],
                changeCursor: 1,
            },
        }));
        const account = bindHost({
            post,
            resolveServerFeaturesSnapshot: () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
        });

        await expect(account.collection(collectionDefinition).batch([
            {
                kind: 'put',
                value: { id: 'task-1', status: 'open', privateNote: 'first private note' },
                expectedRevision: 'absent',
            },
            {
                kind: 'put',
                value: { id: 'task-2', status: 'open', privateNote: 'second private note' },
                expectedRevision: 'absent',
            },
        ])).resolves.toMatchObject({ status: 'updated' });
        expect(post).toHaveBeenCalledOnce();
    });

    it.each(['put', 'forget'] as const)('preserves a retryable confirmed server rollback for Collection %s', async (operation) => {
        const account = bindHost({
            post: async () => ({
                status: 503,
                data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 },
            }),
        });
        const collection = account.collection(collectionDefinition);
        const result = operation === 'forget'
            ? collection.forget('task-1', { expectedRevision: 1 })
            : collection.put({ id: 'task-1', status: 'open', privateNote: 'keep private' }, { expectedRevision: 1 });

        await expect(result).rejects.toMatchObject({
            code: 'database_transaction_conflict_exhausted',
            details: { error: 'database_transaction_conflict_exhausted', statusCode: 503 },
            retryable: true,
        } satisfies Partial<PluginError>);
    });

    it.each([
        { status: 500, data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } },
        { status: 503, data: { error: 'database_transaction_conflict_exhausted' } },
        { status: 503, data: { error: 'database_connection_unavailable', statusCode: 503 } },
    ])('keeps an unconfirmed server mutation failure unknown ($status/$data.error)', async (response) => {
        const account = bindHost({ post: async () => response });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1', status: 'open', privateNote: 'keep private',
        }, { expectedRevision: 1 })).rejects.toMatchObject({
            code: 'plugin_collection_outcome_unknown', retryable: false,
        } satisfies Partial<PluginError>);
    });

    it('preserves typed Collection quota errors from the server', async () => {
        const account = bindHost({
            post: async () => ({
                status: 409,
                data: {
                    error: 'collection_quota_incompatible',
                    dimension: 'maxAccountBytes',
                    effectiveMaximum: 1024,
                },
            }),
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'keep private',
        }, { expectedRevision: 'absent' })).rejects.toMatchObject({
            code: 'collection_quota_incompatible',
            details: { dimension: 'maxAccountBytes', effectiveMaximum: 1024 },
        } satisfies Partial<PluginError>);
    });

    it('keeps per-key conditional versions independent of a newer whole Account row', async () => {
        const wire = createAccountKvWireStore({
            v: 1,
            values: {
                first: { version: 0, value: 'initial-first' },
                other: { version: 0, value: 'initial-other' },
            },
        });
        const firstReader = bindHost({ get: wire.get, post: wire.post });
        const secondReader = bindHost({ get: wire.get, post: wire.post });

        await expect(firstReader.kv.get('first')).resolves.toEqual({
            version: 0,
            value: 'initial-first',
        });
        await expect(secondReader.kv.get('first')).resolves.toEqual({
            version: 0,
            value: 'initial-first',
        });

        await expect(firstReader.kv.set('other', 'newer-other', {
            expectedVersion: 0,
        })).resolves.toEqual({ version: 1 });
        await expect(secondReader.kv.set('first', 'newer-first', {
            expectedVersion: 0,
        })).resolves.toEqual({ version: 1 });
        await expect(firstReader.kv.set('first', 'stale-first', {
            expectedVersion: 0,
        })).rejects.toMatchObject({
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);
        await expect(firstReader.kv.get('first')).resolves.toEqual({
            version: 1,
            value: 'newer-first',
        });
    });

    /**
     * The Account row is the unit of contention. A concurrent writer that
     * touched only a disjoint logical key still conflicts the physical CAS, and
     * the daemon reports that typed conflict instead of re-reading and writing
     * a second time behind the author's back.
     */
    it('reports a typed conflict from one write when only a disjoint aggregate-row key changed', async () => {
        let reads = 0;
        const writes: unknown[] = [];
        const account = bindHost({
            get: async () => {
                reads += 1;
                return {
                    status: 200,
                    data: {
                        status: 'present' as const,
                        revision: 4,
                        content: {
                            t: 'plain' as const,
                            v: {
                                v: 1 as const,
                                values: {
                                    other: { version: 0, value: 'before' },
                                },
                            },
                        },
                    },
                };
            },
            post: async (_url, body) => {
                const request = PluginAccountStorageMutationRequestV1Schema.parse(JSON.parse(body));
                writes.push(request);
                return {
                    status: 200,
                    data: { status: 'conflict' as const, revision: 5 },
                };
            },
        });

        await expect(account.kv.set('target', 'mine', {
            expectedVersion: 'absent',
        })).rejects.toMatchObject({
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);

        expect(writes).toEqual([
            {
                expectedRevision: 4,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        values: {
                            other: { version: 0, value: 'before' },
                            target: { version: 0, value: 'mine' },
                        },
                    },
                },
            },
        ]);
        expect(reads).toBe(1);
    });

    it('never replays a daemon transaction callback whose derived write lost the row CAS', async () => {
        let reads = 0;
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'conflict' as const, revision: 2 },
        }));
        const account = bindHost({
            get: async () => {
                reads += 1;
                return {
                    status: 200,
                    data: {
                        status: 'present' as const,
                        revision: reads,
                        content: {
                            t: 'plain' as const,
                            v: {
                                v: 1 as const,
                                values: {
                                    source: {
                                        version: reads - 1,
                                        value: reads + 1,
                                    },
                                },
                            },
                        },
                    },
                };
            },
            post,
        });
        const callback = vi.fn(async (transaction: AccountKvTransaction) => {
            const source = await transaction.get<number>('source');
            await transaction.set(
                'derived',
                (source && 'value' in source ? source.value : 0) * 2,
                { expectedVersion: 'absent' },
            );
        });

        await expect(account.kv.transaction(callback)).rejects.toMatchObject({
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);
        expect(callback).toHaveBeenCalledOnce();
        expect(post).toHaveBeenCalledOnce();
        expect(reads).toBe(1);
    });

    /**
     * A service write from inside the callback is a real separate mutation, so
     * it advances the physical row the enclosing transaction already sampled.
     * The transaction therefore loses its one CAS and reports a typed conflict
     * rather than being silently rebased on top of the author's own write.
     */
    it('treats a service write from an Account KV callback as a separate mutation that conflicts the enclosing transaction', async () => {
        const wire = createAccountKvWireStore();
        const account = bindHost({ get: wire.get, post: wire.post });

        await expect(account.kv.transaction(async (transaction) => {
            await transaction.set('transaction-write', 1, { expectedVersion: 'absent' });
            await expect(account.kv.transaction(async (nested) => await nested.set(
                'nested-transaction-write',
                4,
                { expectedVersion: 'absent' },
            ))).rejects.toMatchObject({ code: 'plugin_account_kv_invalid' });
            await expect(account.kv.set(
                'callback-service-write',
                2,
                { expectedVersion: 'absent' },
            )).resolves.toEqual({ version: 0 });
        })).rejects.toMatchObject({
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);

        await expect(account.kv.get('callback-service-write')).resolves.toEqual({
            version: 0,
            value: 2,
        });
        await expect(account.kv.get('transaction-write')).resolves.toBeNull();
        await expect(account.kv.get('nested-transaction-write')).resolves.toBeNull();
    });

    it('honors cancellation supplied to one daemon transaction method before writing', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'updated' as const, revision: 0 },
        }));
        const account = bindHost({
            get: async () => ({ status: 200, data: { status: 'absent' as const } }),
            post,
        });
        const cancellation = new AbortController();
        cancellation.abort();

        await expect(account.kv.transaction(async (transaction) => await transaction.set(
            'cancelled',
            true,
            { expectedVersion: 'absent', signal: cancellation.signal },
        ))).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
        expect(post).not.toHaveBeenCalled();
    });

    it('keeps an inner daemon transaction signal active through the physical commit', async () => {
        const post = vi.fn(async () => ({
            status: 200,
            data: { status: 'updated' as const, revision: 0 },
        }));
        const account = bindHost({
            get: async () => ({ status: 200, data: { status: 'absent' as const } }),
            post,
        });
        const cancellation = new AbortController();

        await expect(account.kv.transaction(async (transaction) => {
            await transaction.set('cancelled', true, {
                expectedVersion: 'absent',
                signal: cancellation.signal,
            });
            cancellation.abort();
        })).rejects.toMatchObject({ code: 'plugin_collection_cancelled' });
        expect(post).not.toHaveBeenCalled();
    });

    it('preserves the exact conflict after the single daemon CAS settles despite cancellation', async () => {
        const cancellation = new AbortController();
        const get = vi.fn(async () => ({
            status: 200,
            data: { status: 'absent' as const },
        }));
        const post = vi.fn(async () => {
            cancellation.abort();
            return {
                status: 200,
                data: { status: 'conflict' as const, revision: 0 },
            };
        });
        const account = bindHost({ get, post, signal: cancellation.signal });

        await expect(account.kv.set('target', 'mine', {
            expectedVersion: 'absent',
        })).rejects.toMatchObject({ code: 'plugin_account_kv_conflict' });

        expect(post).toHaveBeenCalledOnce();
        expect(get).toHaveBeenCalledOnce();
    });

    it('retains and exposes deletion versions so stale absence cannot resurrect a key', async () => {
        const wire = createAccountKvWireStore({
            v: 1,
            values: {
                checkpoint: { version: 0, value: { offset: 1 } },
            },
        });
        const account = bindHost({ get: wire.get, post: wire.post });

        await expect(account.kv.delete('checkpoint', { expectedVersion: 0 })).resolves.toEqual({
            version: 1,
            deleted: true,
        });
        await expect(account.kv.get('checkpoint')).resolves.toEqual({
            version: 1,
            deleted: true,
        });
        await expect(account.kv.list()).resolves.toEqual({
            items: [{ key: 'checkpoint', version: 1, deleted: true }],
        });
        // The rule itself lives in the Protocol row owner, whose own error class
        // already carries this `code`. Asserting the name too is what proves the
        // daemon translated it into the author-facing `PluginError` the canonical
        // recognizer accepts — without it this assertion passes unchanged when the
        // translation is removed and a raw internal error reaches the plugin.
        await expect(account.kv.set('checkpoint', { offset: 2 }, {
            expectedVersion: 'absent',
        })).rejects.toMatchObject({
            name: 'PluginError',
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);
        await expect(account.kv.set('checkpoint', { offset: 2 }, {
            expectedVersion: 1,
        })).resolves.toEqual({ version: 2 });
        await expect(account.kv.get('checkpoint')).resolves.toEqual({
            version: 2,
            value: { offset: 2 },
        });
    });

    it('binds Account-KV pagination to the row revision and reports a stale cursor', async () => {
        const wire = createAccountKvWireStore({
            v: 1,
            values: {
                alpha: { version: 0, value: 'a' },
                beta: { version: 0, value: 'b' },
                gamma: { version: 0, value: 'g' },
            },
        });
        const account = bindHost({ get: wire.get, post: wire.post });
        const concurrentWriter = bindHost({ get: wire.get, post: wire.post });

        const firstPage = await account.kv.list({ limit: 1 });
        expect(firstPage).toEqual({
            items: [{ key: 'alpha', version: 0, value: 'a' }],
            nextCursor: expect.any(String),
        });
        await concurrentWriter.kv.set('gamma', 'g2', { expectedVersion: 0 });
        await expect(account.kv.list({ cursor: firstPage.nextCursor })).rejects.toMatchObject({
            code: 'plugin_account_kv_cursor_stale',
        } satisfies Partial<PluginError>);
    });

    it('runs Account KV callbacks once against one CAS snapshot and seals E2EE rows in the KV-only domain', async () => {
        let revision: number | 'absent' = 'absent';
        let content: unknown = null;
        const post = vi.fn(async (url: string, body: string) => {
            if (url.endsWith('/v1/account/encryption')) {
                return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            }
            const request = JSON.parse(body) as Readonly<{ expectedRevision: number | 'absent'; content: Readonly<{ t: string; c?: string }> | null }>;
            if (request.expectedRevision !== revision) {
                return { status: 200, data: { status: 'conflict', revision: revision === 'absent' ? 0 : revision } };
            }
            revision = revision === 'absent' ? 0 : revision + 1;
            content = request.content;
            return { status: 200, data: { status: 'updated', revision } };
        });
        const account = bindHost({
            credentials: encryptedCredentials,
            get: async (url) => {
                if (url.endsWith('/v1/account/encryption')) {
                    return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                }
                return revision === 'absent'
                    ? { status: 200, data: { status: 'absent' } }
                    : { status: 200, data: { status: 'present', revision, content } };
            },
            post,
            randomBytes: (length) => new Uint8Array(length).fill(4),
        });
        const callback = vi.fn(async (transaction: AccountKvTransaction) => {
            await transaction.set('first', { enabled: true }, { expectedVersion: 'absent' });
            expect(await transaction.get('first')).toEqual({ version: 0, value: { enabled: true } });
            await transaction.set('second', ['value'], { expectedVersion: 'absent' });
            await transaction.set('projects/one', { id: 'project-1' }, { expectedVersion: 'absent' });
            await transaction.set('projects/two', { id: 'project-2' }, { expectedVersion: 'absent' });
            await transaction.set('tasks/one', { id: 'task-1' }, { expectedVersion: 'absent' });
            return 'committed';
        });

        await expect(account.kv.transaction(callback)).resolves.toBe('committed');
        expect(callback).toHaveBeenCalledOnce();
        const persisted = JSON.parse(
            post.mock.calls.find(([url]) => String(url).includes('/plugin-storage/'))?.[1] ?? 'null',
        ) as Readonly<{
            content: Readonly<{ t: string; c?: string }>;
        }>;
        expect(persisted.content.t).toBe('encrypted');
        expect(openPluginCollectionPrivatePayloadV1({
            material: { type: 'dataKey', machineKey: encryptedCredentials.encryption.machineKey },
            ciphertext: persisted.content.c!,
        })).toBeNull();
        expect(openPluginAccountStoragePrivatePayloadV1({
            material: { type: 'dataKey', machineKey: encryptedCredentials.encryption.machineKey },
            ciphertext: persisted.content.c!,
        })).toEqual({
            v: 1,
            values: {
                first: { version: 0, value: { enabled: true } },
                second: { version: 0, value: ['value'] },
                'projects/one': { version: 0, value: { id: 'project-1' } },
                'projects/two': { version: 0, value: { id: 'project-2' } },
                'tasks/one': { version: 0, value: { id: 'task-1' } },
            },
        });
        await expect(account.kv.get('first')).resolves.toEqual({ version: 0, value: { enabled: true } });
        await expect(account.kv.list({ limit: 1 })).resolves.toEqual({
            items: [{ key: 'first', version: 0, value: { enabled: true } }],
            nextCursor: expect.any(String),
        });
        const projects = await account.kv.list({ prefix: 'projects/', limit: 1 });
        expect(projects).toEqual({
            items: [{ key: 'projects/one', version: 0, value: { id: 'project-1' } }],
            nextCursor: expect.any(String),
        });
        await expect(account.kv.list({
            prefix: 'projects/',
            cursor: projects.nextCursor,
        })).resolves.toEqual({
            items: [{ key: 'projects/two', version: 0, value: { id: 'project-2' } }],
        });
        await expect(account.kv.list({
            prefix: 'tasks/',
            cursor: projects.nextCursor,
        })).rejects.toMatchObject({
            code: 'plugin_account_kv_invalid',
        } satisfies Partial<PluginError>);
    });

    it('does not replay a transaction callback when a touched key changed during the row CAS', async () => {
        let reads = 0;
        const post = vi.fn(async (_url: string, _body: string) => ({
            status: 200,
            data: { status: 'conflict' as const, revision: 0 },
        }));
        const account = bindHost({
            get: async () => {
                reads += 1;
                return reads === 1
                    ? { status: 200, data: { status: 'absent' as const } }
                    : {
                        status: 200,
                        data: {
                            status: 'present' as const,
                            revision: 0,
                            content: {
                                t: 'plain' as const,
                                v: {
                                    v: 1 as const,
                                    values: {
                                        checkpoint: { version: 0, value: { attempt: 'external' } },
                                    },
                                },
                            },
                        },
                    };
            },
            post,
        });
        const callback = vi.fn(async (transaction: AccountKvTransaction) => {
            await transaction.set('checkpoint', { attempt: 1 }, { expectedVersion: 'absent' });
            return 'settled';
        });

        await expect(account.kv.transaction(callback)).rejects.toMatchObject({
            code: 'plugin_account_kv_conflict',
        } satisfies Partial<PluginError>);
        expect(callback).toHaveBeenCalledOnce();
        expect(post).toHaveBeenCalledOnce();
        expect(reads).toBe(1);
    });

    /**
     * Protocol's strict-JSON admission is iterative and deliberately carries no
     * depth quota, but the request still has to be serialized, and on the
     * recursive `JSON.stringify` builds this daemon ships on that serializer can
     * refuse an admitted value. Only the operation that runs the serializer can
     * say a refusal came from it: the host therefore encodes its own request
     * body and classifies that refusal there.
     *
     * Everything the transport can throw is a different fact. `RangeError` is
     * not a transport-versus-serializer discriminator — a response larger than
     * the engine's maximum string length raises `RangeError: Invalid string
     * length` out of the very same call — so a client that reads `RangeError`
     * off the whole request tells a caller its data is permanently bad and takes
     * a recoverable outage off the retry path.
     */
    it('classifies a transport RangeError after an issued Collection mutation as an unknown outcome', async () => {
        const bodies: unknown[] = [];
        const account = bindHost({
            post: async (_url, body) => {
                bodies.push(body);
                throw new RangeError('Invalid string length');
            },
        });

        await expect(account.collection(collectionDefinition).put({
            id: 'task-1',
            status: 'open',
            privateNote: 'keep private',
        }, { expectedRevision: 'absent' })).rejects.toMatchObject({
            code: 'plugin_collection_outcome_unknown',
            retryable: false,
        } satisfies Partial<PluginError>);
        // The host, not the transport, encoded the body — which is what makes a
        // serializer refusal identifiable without capturing transport failures.
        expect(bodies).toHaveLength(1);
        expect(typeof bodies[0]).toBe('string');
        expect(JSON.parse(bodies[0] as string)).toMatchObject({
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
        });
    });

    it('sends preencoded Account KV bytes without transport reparsing and rejects a retired Account', async () => {
        let current = true;
        const encodedBodies: string[] = [];
        const adapterBodies: unknown[] = [];
        const transport = axios.create({
            adapter: async config => {
                adapterBodies.push(config.data);
                return { config, headers: {}, statusText: '', status: 200,
                    data: { status: 'updated', revision: 0 } };
            },
        });
        const parse = vi.spyOn(JSON, 'parse');
        try {
            const account = bindHost({
                isCurrentAccount: () => current,
                get: async () => ({ status: 200, data: { status: 'absent' } }),
                post: async (url, body, config) => {
                    encodedBodies.push(body);
                    return await transport.post(url, body, config);
                },
            });

            await expect(account.kv.set('checkpoint', { attempt: 1 }, { expectedVersion: 'absent' }))
                .resolves.toEqual({ version: 0 });
            expect(encodedBodies).toHaveLength(1);
            expect(adapterBodies).toEqual(encodedBodies);
            expect(parse.mock.calls.filter(([value]) => encodedBodies.includes(value))).toHaveLength(0);

            current = false;
            await expect(account.kv.set('checkpoint', { attempt: 2 }, { expectedVersion: 'absent' }))
                .rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' } satisfies Partial<PluginError>);
            expect(adapterBodies).toHaveLength(1);
        } finally {
            parse.mockRestore();
        }
    });

    it('classifies a transport RangeError after an issued Account KV write as an unknown outcome', async () => {
        const account = bindHost({
            get: async () => ({ status: 200, data: { status: 'absent' } }),
            post: async () => {
                throw new RangeError('Invalid string length');
            },
        });

        await expect(account.kv.set('deep', { nested: true }, { expectedVersion: 'absent' }))
            .rejects.toMatchObject({
                code: 'plugin_account_storage_outcome_unknown',
                retryable: false,
            } satisfies Partial<PluginError>);
    });
});

describe('bundled Collection queries in a guest Session', () => {
    const accountId = 'guest-account';
    const telemetry = 'happier.telemetry';
    const machine = { machineId: 'host-machine', installationId: 'host-installation' };

    function openGuestStorage(pluginId: string, definition: PluginAccountCollectionDefinition,
        signal: AbortSignal, mode: 'plain' | 'e2ee', approved?: 'open' | 'closed' | 'ends') {
        const post = vi.fn(async (): Promise<never> => { throw new Error('The installed Account has no guest rows'); });
        const manifest = pluginId === DATABASE_PLUGIN_ID_V1 ? workbenchManifest : telemetryManifest;
        const contribution = normalizePluginManifestV2(manifest).contributes.accountCollections.find(contract => contract.id === definition.id);
        if (!contribution) throw new Error('Expected the bundled Collection contribution');
        const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
        const guestCredentials = { encryption: null, token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.guest` } satisfies StoredCredentials;
        const guestHome = 'https://requester.example.test';
        const foundPage = (cursor?: string, fromApp = false) => {
            const workbench = pluginId === DATABASE_PLUGIN_ID_V1;
            const rowId = cursor === 'guest-page-2' ? 'guest-connection-2'
                : workbench ? 'guest-connection' : approved === 'ends' && fromApp ? 'guest-approved-issue' : 'guest-issue';
            const value = workbench ? {
                connectionId: rowId, ownerAccountId: accountId, engine: 'sqlite', label: rowId,
                savedSecretRef: 'guest-secret', placement: 'machine', agentAccess: 'read', projectKey: 'guest-project',
                originScope: { kind: 'machine', serverId: 'guest-home', accountId }, originMachine: machine,
            } : record(rowId, 'open', 40);
            return { rows: [{ rowId, value, revision: 1 }], changeCursor: 3,
                ...(cursor ? {} : { nextCursor: 'guest-page-2' }) };
        };
        const validate = compilePluginJsonSchema(contract.schema);
        const host = createAccountPluginDataStorageHost({
            contracts: [contract],
            readCredentials: async () => encryptedCredentials,
            isCurrentAccount: () => true,
            resolveAccountScopeKey: () => ACCOUNT_SCOPE_KEY,
            resolveBaseUrl: () => 'https://installed.example.test',
            http: {
                get: post,
                post: async (url, body, config) => {
                    if (mode !== 'plain' || url !== guestHome + PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1
                        || !isRecord(config.headers) || config.headers.Authorization !== `Bearer ${guestCredentials.token}`) {
                        return await post();
                    }
                    const query = PluginCollectionQueryRequestV1Schema.parse(JSON.parse(body));
                    const page = foundPage(query.cursor);
                    const rows = page.rows.map(row => {
                        const encoded = collectionCodec.encodePluginCollectionLogicalValueV1({
                            contract, ownerAccountId: accountId, value: row.value, isValidLogicalValue: validate,
                            encryptionMode: 'plain', material: null, writePolicy: null, randomBytes: tweetnacl.randomBytes,
                        });
                        if (encoded.status !== 'encoded') throw new Error('Expected the Home Collection row');
                        return { rowId: encoded.rowId, content: encoded.content, projection: encoded.projection, revision: row.revision };
                    });
                    return { status: 200, data: { ...page, rows } };
                },
            },
        });
        if (mode === 'plain') {
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                if (url !== guestHome + '/v1/account/encryption/currentness'
                    || config?.headers?.Authorization !== `Bearer ${guestCredentials.token}`) return await post();
                return { status: 200, data: currentnessFor(guestCredentials) };
            });
            onTestFinished(() => get.mockRestore());
        }
        const proof = (guest = accountId, home = 'guest-home', withData = false) => ({
            binding: { accountId: guest, custodianAccountId: 'installed', accountEncryptionMode: mode,
                serverIdentityId: home, authentication: { kind: 'account' } },
            requesterAccountProjection: { [requesterActionContext]: {
                savedSecretOperationContext: {}, credentials: guestCredentials, serverHttpBaseUrl: guestHome,
                isCurrent: async () => true,
                ...(withData ? { invocation: { requesterPolicy: { pluginData: [{ pluginId, kv: [], queries: [definition.id] }] } } } : {}),
            } },
        }) as unknown as ExternalActionExecutionAuthorizationV1;
        const authorization = proof(accountId, 'guest-home', mode === 'e2ee' && !approved);
        const agent = approved === 'ends' ? {
            credentials: guestCredentials, attribution: { accountId },
            homeServerIdentityId: 'guest-home', accountEncryptionMode: 'plain',
        } as AdmittedRequesterSessionBootstrap : undefined;
        let appClosed = false;
        let finishApproval: (() => void) | undefined;
        if (mode === 'e2ee' || approved) {
            const decision = approved ? proof(accountId, 'guest-home', true) : authorization;
            finishApproval = retainRequestPluginCollectionQuery(decision, async operation => {
                if (mode === 'e2ee') {
                    const cipher = createExternalActionContinuationCipherV2({ payload: { c: 'predecessor' } } as ExternalActionRequestEnvelopeV2,
                        { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) }, tweetnacl.randomBytes);
                    const encoded = await cipher.encryptRaw(operation);
                    expect(await cipher.decryptRaw(encoded)).toEqual(JSON.parse(JSON.stringify(operation)));
                }
                if (operation.collectionId !== definition.id) throw new Error('Expected the guest Collection query');
                if (appClosed || approved === 'closed') throw new DOMException('The App closed', 'AbortError');
                if (operation.kind === 'query') return foundPage(operation.query.cursor, true);
                const page = foundPage();
                const ownerAccountId = 'different-owner';
                return { rows: page.rows.map(row => ({ ...row, ownerAccountId, access: 'view',
                    value: { ...row.value, ownerAccountId } })) };
            });
            if (approved) {
                for (const foreign of [proof('another-account'), proof(accountId, 'another-home')]) {
                    retainApprovedAskPluginData(foreign, decision);
                    expect(readRequestPluginCollectionQuery(foreign)).toBeUndefined();
                }
                retainApprovedAskPluginData(agent ?? authorization, decision);
            }
        }
        const bind = () => {
            const account = host.bind({ pluginId, occurrenceId: 'guest-collection', signal,
                isOccurrenceCurrent: () => !signal.aborted,
                requester: agent ? { accountId, agentCaller: true,
                    sessionAccount: { credentials: guestCredentials, serverHttpBaseUrl: guestHome,
                        isCurrent: async () => true } as AdmittedRequesterSessionBootstrap['savedSecretOperationContext'],
                    approvalContext: { requesterSessionBootstrap: agent } as never,
                } : { accountId, approvalContext: { externalActionExecutionAuthorization: authorization } as never },
            });
            if (!account) throw new Error('Expected the guest Account binding');
            return account;
        };
        return { account: bind(), post, bind, closeApp() {
            appClosed = true;
            finishApproval?.();
        } };
    }

    it.each(['plain', 'e2ee'] as const)('opens the Workbench catalogue with the %s guest Account', async mode => {
        const signal = new AbortController().signal;
        const { account, post } = openGuestStorage(DATABASE_PLUGIN_ID_V1, databaseConnections, signal, mode);
        const context = {
            signal, agentCaller: false, authority: 'present_user', invokedAtMs: 1,
            chosenMachine: machine, requesterAccount: { accountId, serverId: 'guest-home' },
            services: { storage: { account } },
        } as Parameters<typeof listSavedCatalogue>[2];
        await expect(listSavedCatalogue({ kind: 'catalog', projectKey: 'guest-project' }, accountId, context))
            .resolves.toMatchObject({ targets: [{ target: { kind: 'connection', ownerAccountId: accountId, connectionId: 'guest-connection' } }],
                nextCursor: 'guest-page-2' });
        await expect(listSavedCatalogue({ kind: 'catalog', projectKey: 'guest-project', cursor: 'guest-page-2' }, accountId, context))
            .resolves.toMatchObject({ targets: [{ target: { kind: 'connection', ownerAccountId: accountId, connectionId: 'guest-connection-2' } }] });
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['plain', 'e2ee'] as const)('lists the approved Agent’s shared Workbench rows (%s)', async mode => {
        const signal = new AbortController().signal;
        const { account, post } = openGuestStorage(DATABASE_PLUGIN_ID_V1, databaseConnections, signal, mode, 'open');
        const context = {
            signal, agentCaller: true, authority: 'account_automation', invokedAtMs: 1,
            chosenMachine: machine, requesterAccount: { accountId, serverId: 'guest-home' },
            services: { storage: { account } },
        } as Parameters<typeof listSavedCatalogue>[2];
        await expect(listSavedCatalogue({ kind: 'catalog', teamId: 'guest-team' }, accountId, context))
            .resolves.toMatchObject({ targets: [{ target: { kind: 'connection', ownerAccountId: 'different-owner', connectionId: 'guest-connection' } }] });
        expect(post).not.toHaveBeenCalled();
    });

    it('reports the requester’s Account data unavailable when the App closes during the replay', async () => {
        const signal = new AbortController().signal;
        const { account, post } = openGuestStorage(DATABASE_PLUGIN_ID_V1, databaseConnections, signal, 'e2ee', 'closed');
        await expect(account.collection(databaseConnections).sharing.sharedWithMe())
            .rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
        expect(post).not.toHaveBeenCalled();
    });

    it('lets the same plain guest Agent scan again after its approved App scan ends', async () => {
        const signal = new AbortController().signal;
        const { account, bind, closeApp, post } = openGuestStorage(telemetry, TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
            signal, 'plain', 'ends');
        const { actions } = createUnavailablePluginServices();
        const scan = (storage: typeof account) => scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 1 } }, {
            signal, accountScope: { serverId: 'guest-home', accountId },
            services: { storage: { account: storage }, actions },
        });
        await expect(scan(account)).resolves.toMatchObject({ kind: 'page', observations: [{ localRef: { entryId: 'guest-approved-issue' } }] });
        closeApp();
        await expect(scan(bind())).resolves.toMatchObject({ kind: 'page', observations: [{ localRef: { entryId: 'guest-issue' } }] });
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['plain', 'e2ee'] as const)('opens the Telemetry Exceptions feed with the %s guest Account', async mode => {
        const signal = new AbortController().signal;
        const { account, post } = openGuestStorage(telemetry, TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, signal, mode);
        const context = { signal, accountScope: { serverId: 'guest-home', accountId },
            services: { storage: { account }, actions: createUnavailablePluginServices().actions },
        } satisfies Parameters<typeof scanTelemetryExceptions>[1];
        await expect(scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 1 } }, context))
            .resolves.toMatchObject({ kind: 'page', observations: [{ localRef: { entryId: 'guest-issue' } }] });
        expect(post).not.toHaveBeenCalled();
    });
});
