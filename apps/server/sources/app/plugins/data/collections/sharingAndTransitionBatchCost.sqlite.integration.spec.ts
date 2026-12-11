import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeBase64, sealPluginCollectionPrivatePayloadV1, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import type { AccountEncryptionMigrateCollectionStageItem } from '@happier-dev/protocol/account/encryptionMigrate';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { applyPluginCollectionAccountEncryptionTransitionInTx } from './accountEncryptionTransition';
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from './contracts';
import { listSharedCollectionResources } from './sharingResourceService';
import { backfillPluginCollectionUsageTotalsInTx } from './usageTotals';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Plugin collection multi-owner sharing & encryption transition SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-plugin-sharing-transition-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionGrant.deleteMany();
        await db.pluginCollectionIndexEntry.deleteMany();
        await db.pluginCollectionIndexState.deleteMany();
        await db.pluginCollectionProjection.deleteMany();
        await db.pluginCollectionRelation.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionUsage.deleteMany();
        await db.pluginCollectionContractUsage.deleteMany();
        await db.pluginCollectionAbsenceEpoch.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountPluginRelease.deleteMany();
        await db.accountPluginIntent.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches contract admission across 16 distinct owners in listSharedCollectionResources', async () => {
        const pluginId = `example.shared.cost.${randomUUID().slice(0, 8)}`;
        const collectionId = 'notes';
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Shared list batch cost',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: collectionId,
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: 64 },
                            title: { type: 'string', maxLength: 128 },
                            status: { type: 'string', enum: ['open', 'closed'] },
                        },
                        required: ['id', 'title', 'status'],
                        additionalProperties: false,
                    },
                    serverReadable: ['id', 'status'],
                    indexes: [{ id: 'by-status', fields: [{ field: 'status', direction: 'asc' }] }],
                }],
            },
        };
        const refs = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contractRef = refs[0]!;
        const contractRow = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId, collectionId },
        });
        const viewer = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
            select: { id: true },
        });

        const ownerCount = 16;
        const ownerIds: string[] = [];
        for (let i = 0; i < ownerCount; i += 1) {
            const owner = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
                select: { id: true },
            });
            ownerIds.push(owner.id);
            await db.accountPluginIntent.create({
                data: {
                    accountId: owner.id,
                    pluginId,
                    desiredVersion: '1.0.0',
                    enabled: true,
                    offlineUiHosting: 'disabled',
                    writableCollections: [...refs],
                },
            });
            await db.accountPluginRelease.create({
                data: {
                    accountId: owner.id,
                    pluginId,
                    version: '1.0.0',
                    archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
                    normalizedManifest: manifest,
                    collectionContracts: [...refs],
                    uiSlots: [],
                },
            });
            const row = await db.pluginCollectionRow.create({
                data: {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowId: `note-${String(i).padStart(2, '0')}`,
                    revision: 1,
                    schemaVersion: contractRef.schemaVersion,
                    contractId: contractRow.id,
                    contractDigest: contractRef.contractDigest,
                    contentEnvelope: { t: 'plain', v: { title: `Shared note ${i}` } },
                },
                select: { id: true, rowId: true },
            });
            await db.pluginCollectionProjection.createMany({
                data: [
                    {
                        rowDbId: row.id,
                        accountId: owner.id,
                        pluginId,
                        collectionId,
                        rowId: row.rowId,
                        fieldId: 'id',
                        typedEncodedValue: JSON.stringify(row.rowId),
                        rowRevision: 1,
                    },
                    {
                        rowDbId: row.id,
                        accountId: owner.id,
                        pluginId,
                        collectionId,
                        rowId: row.rowId,
                        fieldId: 'status',
                        typedEncodedValue: JSON.stringify('open'),
                        rowRevision: 1,
                    },
                ],
            });
            await db.pluginCollectionGrant.create({
                data: {
                    principalKind: 'account',
                    rowDbId: row.id,
                    accountId: viewer.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
        }

        const measured = await captureSqlTelemetry(() =>
            listSharedCollectionResources(viewer.id, {
                pluginId,
                collectionId,
                readerContext: contractRef,
                limit: 50,
            }),
        );

        expect(measured.result.resources).toHaveLength(ownerCount);
        expect(new Set(measured.result.resources.map((r) => r.ownerAccountId))).toEqual(new Set(ownerIds));
        expect(measured.result.resources.every((r) => r.access === 'view')).toBe(true);

        const summary = measured.summary!;
        const accountSelects = countTableVerb(summary, 'SELECT', 'Account');
        const contractSelects = countTableVerb(summary, 'SELECT', 'PluginCollectionContract');
        expect(accountSelects).toBeLessThanOrEqual(3);
        expect(contractSelects).toBeLessThanOrEqual(2);
        expect(summary.sqlCount).toBeLessThanOrEqual(16);
    });

    it('batches row, projection, relation, index-entry, and key-envelope writes in applyPluginCollectionAccountEncryptionTransitionInTx', async () => {
        const pluginId = `example.transition.cost.${randomUUID().slice(0, 8)}`;
        const collectionId = 'tasks';
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: '1.0.0',
            displayName: 'Transition batch cost',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: collectionId,
                    schemaVersion: 1,
                    schema: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: 64 },
                            status: { type: 'string', enum: ['open', 'closed'] },
                            priority: { type: 'number' },
                        },
                        required: ['id', 'status', 'priority'],
                        additionalProperties: false,
                    },
                    serverReadable: ['status', 'priority'],
                    indexes: [
                        { id: 'by-status', fields: [{ field: 'status', direction: 'asc' }] },
                        { id: 'by-priority', fields: [{ field: 'priority', direction: 'desc' }] },
                    ],
                }],
            },
        };
        const [ref] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        if (!ref) throw new Error('Expected materialized collection contract');
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId, collectionId },
        });

        const makeIdentity = (accountId: string) => {
            const auth = tweetnacl.sign.keyPair();
            const content = tweetnacl.box.keyPair();
            const publicKey = Buffer.from(auth.publicKey).toString('hex');
            const sig = signAccountContentKeyBindingV1({
                contentPublicKey: content.publicKey,
                accountSigningSecretKey: auth.secretKey,
            });
            return {
                accountId,
                fields: {
                    publicKey,
                    contentPublicKey: new Uint8Array(content.publicKey),
                    contentPublicKeySig: new Uint8Array(sig),
                },
                fingerprint: computeContentPublicKeyFingerprint(content.publicKey),
            };
        };

        const ownerId = `transition-owner-${randomUUID().slice(0, 8)}`;
        const peerId = `transition-peer-${randomUUID().slice(0, 8)}`;
        const ownerIdentity = makeIdentity(ownerId);
        const peerIdentity = makeIdentity(peerId);
        await db.account.create({ data: { id: ownerId, encryptionMode: 'plain', seq: 0 } });
        await db.account.create({ data: { id: peerId, encryptionMode: 'e2ee', seq: 0, ...peerIdentity.fields } });

        await inTx((tx) =>
            preparePluginCollectionWritableContractsTx({ tx, accountId: ownerId, pluginId, contracts: [ref] }),
        );
        const indexStates = await db.pluginCollectionIndexState.findMany({
            where: { accountId: ownerId, pluginId, collectionId },
            orderBy: { indexId: 'asc' },
        });
        expect(indexStates).toHaveLength(2);
        await db.pluginCollectionIndexState.updateMany({
            where: { accountId: ownerId, pluginId, collectionId },
            data: { buildState: 'ready', indexedThroughRevision: 1 },
        });

        const rowCount = 16;
        const sharedCount = 4;
        const items: AccountEncryptionMigrateCollectionStageItem[] = [];
        const createdRowIds: string[] = [];
        for (let i = 0; i < rowCount; i += 1) {
            const rowId = `row-${String(i).padStart(2, '0')}`;
            const row = await db.pluginCollectionRow.create({
                data: {
                    accountId: ownerId,
                    pluginId,
                    collectionId,
                    rowId,
                    revision: 1,
                    schemaVersion: ref.schemaVersion,
                    contractId: contract.id,
                    contractDigest: ref.contractDigest,
                    contentEnvelope: { t: 'plain', v: {} },
                },
                select: { id: true },
            });
            createdRowIds.push(row.id);
            await db.pluginCollectionProjection.createMany({
                data: [
                    {
                        rowDbId: row.id,
                        accountId: ownerId,
                        pluginId,
                        collectionId,
                        rowId,
                        fieldId: 'status',
                        typedEncodedValue: JSON.stringify('open'),
                        rowRevision: 1,
                    },
                    {
                        rowDbId: row.id,
                        accountId: ownerId,
                        pluginId,
                        collectionId,
                        rowId,
                        fieldId: 'priority',
                        typedEncodedValue: JSON.stringify(i),
                        rowRevision: 1,
                    },
                ],
            });
            await db.pluginCollectionRelation.create({
                data: {
                    accountId: ownerId,
                    sourceRowDbId: row.id,
                    sourcePluginId: pluginId,
                    sourceCollectionId: collectionId,
                    sourceRowId: rowId,
                    relationId: 'linked',
                    targetKind: 'collectionRow',
                    targetPluginId: pluginId,
                    targetCollectionId: collectionId,
                    targetRowId: 'row-00',
                    sourceRevision: 1,
                },
            });
            for (const state of indexStates) {
                await db.pluginCollectionIndexEntry.create({
                    data: {
                        indexStateId: state.id,
                        rowId,
                        rowRevision: 1,
                        encodedSortKey: new Uint8Array([1, i + 1]),
                    },
                });
            }

            if (i < sharedCount) {
                await db.pluginCollectionGrant.create({
                    data: {
                        principalKind: 'account',
                        rowDbId: row.id,
                        accountId: peerId,
                        accessLevel: 'edit',
                        createdByAccountId: ownerId,
                    },
                });
                const rowKey = randomBytes(32);
                const wraps = [ownerIdentity, peerIdentity].map((identity) => ({
                    recipientAccountId: identity.accountId,
                    recipientContentPublicKeyFingerprint: identity.fingerprint,
                    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                        purpose: 'collection',
                        suite: 'legacy',
                        dataKey: rowKey,
                        recipientPublicKey: identity.fields.contentPublicKey,
                        randomBytes,
                    })),
                }));
                items.push({
                    pluginId,
                    collectionId,
                    rowId,
                    expectedRevision: 1,
                    sourceEnvelope: { t: 'plain' as const, v: {} },
                    targetEnvelope: {
                        t: 'encrypted' as const,
                        k: 'collection' as const,
                        c: sealPluginCollectionPrivatePayloadV1({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            material: { type: 'dataKey', machineKey: rowKey },
                            payload: {},
                            randomBytes,
                        }),
                    },
                    schemaVersion: ref.schemaVersion,
                    contractDigest: ref.contractDigest,
                    recipientKeyEnvelopes: wraps,
                });
            } else {
                const accountDataKey = randomBytes(32);
                items.push({
                    pluginId,
                    collectionId,
                    rowId,
                    expectedRevision: 1,
                    sourceEnvelope: { t: 'plain' as const, v: {} },
                    targetEnvelope: {
                        t: 'encrypted' as const,
                        c: sealPluginCollectionPrivatePayloadV1({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            material: { type: 'dataKey', machineKey: accountDataKey },
                            payload: {},
                            randomBytes,
                        }),
                    },
                    schemaVersion: ref.schemaVersion,
                    contractDigest: ref.contractDigest,
                });
            }
        }
        await inTx((tx) => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ownerId }));

        const measured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applyPluginCollectionAccountEncryptionTransitionInTx({
                    tx,
                    accountId: ownerId,
                    fromMode: 'plain',
                    toMode: 'e2ee',
                    ownerContentPublicKeyFingerprint: ownerIdentity.fingerprint,
                    limits: { participantLimit: 64, encodedByteLimit: 4n * 1024n * 1024n },
                    directive: { action: 'migrate', items },
                }),
            ),
        );

        expect(measured.result).toEqual({ status: 'applied' });

        // Verify persisted state across all tables.
        const persistedRows = await db.pluginCollectionRow.findMany({
            where: { id: { in: createdRowIds } },
            select: { revision: true, contentEnvelope: true },
        });
        expect(persistedRows).toHaveLength(rowCount);
        expect(persistedRows.every((r) => r.revision === 2 && (r.contentEnvelope as { t?: string }).t === 'encrypted')).toBe(true);

        const projections = await db.pluginCollectionProjection.findMany({ where: { accountId: ownerId }, select: { rowRevision: true } });
        expect(projections).toHaveLength(rowCount * 2);
        expect(projections.every((p) => p.rowRevision === 2)).toBe(true);

        const relations = await db.pluginCollectionRelation.findMany({ where: { accountId: ownerId }, select: { sourceRevision: true } });
        expect(relations).toHaveLength(rowCount);
        expect(relations.every((r) => r.sourceRevision === 2)).toBe(true);

        const entries = await db.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: { in: indexStates.map((s) => s.id) } },
            select: { rowRevision: true },
        });
        expect(entries).toHaveLength(rowCount * 2);
        expect(entries.every((e) => e.rowRevision === 2)).toBe(true);

        const envelopes = await db.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: { in: createdRowIds } } });
        expect(envelopes).toHaveLength(sharedCount * 2);

        // Cost contracts: O(1) batched writes instead of O(6N) per-row loops.
        const summary = measured.summary!;
        expect(countTableVerb(summary, 'UPDATE', 'PluginCollectionRow')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'PluginCollectionProjection')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'PluginCollectionRelation')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'PluginCollectionIndexEntry')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'DELETE', 'PluginCollectionKeyEnvelope')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'INSERT', 'PluginCollectionKeyEnvelope')).toBeLessThanOrEqual(2);
    });
});
