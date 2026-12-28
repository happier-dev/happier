import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { encodeBase64, sealPluginCollectionPrivatePayloadV1 } from "@happier-dev/protocol";
import type { Prisma } from "@prisma/client";

import { materializePluginCollectionContractsFromManifestTx } from "@/app/plugins/data/collections/contracts";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createConversionRecipientFixture, createSignedAccountContentBinding, storeAccountPqEnrollmentFixture } from "@/testkit/accountEncryption";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import {
    applyPluginCollectionAccountEncryptionMigrationInTx,
    applyPluginCollectionAccountEncryptionTransitionInTx,
    matchPluginCollectionAccountEncryptionMigrationPostStateInTx,
    readPluginCollectionAccountEncryptionMigrationInventoryInTx,
    inspectPluginCollectionAccountEncryptionTransitionInTx,
    validatePluginCollectionAccountEncryptionTransitionStageInTx,
} from "./accountEncryptionTransition";
import { backfillPluginCollectionUsageTotalsInTx } from "./usageTotals";
import { assertPluginCollectionUsageTotalsMatchRows } from "./usageTotals.testkit";

const ACCOUNT_ID = "collection-transition-account";
/** Whatever a plaintext Account's unkeyed derivation produced for this row. */
const PLAIN_MODE_LINK_TAG = "A".repeat(42) + "B";
const PLAIN_MODE_ENTRY_TAG = "B".repeat(42) + "B";
const PLUGIN_ID = "example.transition";
const COLLECTION_ID = "tasks";

const MANIFEST = {
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: "1.0.0",
    displayName: "Collection transition fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: COLLECTION_ID,
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["open", "closed"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
        }],
    },
} as const;

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError("Fixture JSON must be serializable.");
    return JSON.parse(encoded) as Prisma.InputJsonValue;
}

/**
 * One Prisma client exists per test process, so the whole file shares a single
 * harness. A per-`describe` harness throws "Database client is already
 * initialized." in the second block, which silently skips every test it owns.
 */
let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-collection-transition-",
        initAuth: false,
        initEncrypt: false,
        initFiles: false,
    });
}, 120_000);

afterAll(async () => {
    await harness.close();
});

afterEach(async () => {
    harness.resetEnv();
    await harness.resetDbTables([
        () => db.accountChange.deleteMany(),
        () => db.pluginCollectionIndexEntry.deleteMany(),
        () => db.pluginCollectionProjection.deleteMany(),
        () => db.pluginCollectionRelation.deleteMany(),
        () => db.pluginCollectionRow.deleteMany(),
        () => db.pluginCollectionIndexState.deleteMany(),
        () => db.pluginCollectionContract.deleteMany(),
        () => db.account.deleteMany(),
    ]);
});

describe("Collection Account-encryption transition inventory", () => {
    it("converts a shared row with complete resource wraps and removes them on the Plain roundtrip", async () => {
        const owner = ACCOUNT_ID, peer = "collection-transition-peer";
        // The owner's device prepares its new keys before the change; the peer already uses its own.
        const identities = await Promise.all([owner, peer].map(async accountId => {
            const recoverySecret = tweetnacl.randomBytes(32);
            return { accountId, recoverySecret, ...await createConversionRecipientFixture(accountId, recoverySecret),
                fields: createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) };
        }));
        await db.account.create({ data: { id: owner, encryptionMode: 'plain' } });
        await db.account.create({ data: { id: peer, encryptionMode: 'e2ee', ...identities[1]!.fields } });
        await storeAccountPqEnrollmentFixture(peer, identities[1]!.enrollment);
        const [ref] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: MANIFEST }));
        if (!ref) throw new Error('Expected materialized collection');
        const contract = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId: PLUGIN_ID } });
        const row = await db.pluginCollectionRow.create({ data: { accountId: owner, pluginId: PLUGIN_ID, collectionId: COLLECTION_ID,
            rowId: 'shared-transition', revision: 1, schemaVersion: ref.schemaVersion, contractId: contract.id,
            contractDigest: ref.contractDigest, contentEnvelope: { t: 'plain', v: {} } } });
        await db.pluginCollectionProjection.create({ data: { rowDbId: row.id, accountId: owner, pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID, rowId: row.rowId, fieldId: 'status', typedEncodedValue: JSON.stringify('open'), rowRevision: 1 } });
        const index = await db.pluginCollectionIndexState.create({ data: { accountId: owner, pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID, indexId: 'by-status', contractId: contract.id, contractDigest: ref.contractDigest,
            buildState: 'ready', indexedThroughRevision: 1 } });
        await db.pluginCollectionIndexEntry.create({ data: { indexStateId: index.id, rowId: row.rowId,
            rowRevision: 1, encodedSortKey: new Uint8Array([1, 2, 3]) } });
        await db.pluginCollectionGrant.create({ data: { principalKind: 'account', rowDbId: row.id, accountId: peer, accessLevel: 'edit', createdByAccountId: owner } });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: owner }));
        const rowKey = randomBytes(32);
        const wraps = await Promise.all(identities.map(identity => sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient: identity.recipient }, purpose: 'collection', dataKey: rowKey, randomBytes })));
        const encrypted = { t: 'encrypted' as const, k: 'collection' as const, c: sealPluginCollectionPrivatePayloadV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: rowKey }, payload: {}, randomBytes }) };
        const item = { pluginId: PLUGIN_ID, collectionId: COLLECTION_ID, rowId: row.rowId, expectedRevision: 1,
            sourceEnvelope: { t: 'plain' as const, v: {} }, targetEnvelope: encrypted, schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest };
        const parameters = { accountId: owner, fromMode: 'plain' as const, toMode: 'e2ee' as const,
            ownerContentPublicKeyFingerprint: identities[0]!.recipient.bindingFingerprint,
            targetRecipient: identities[0]!.recipient, limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n } };
        await expect(inTx(tx => validatePluginCollectionAccountEncryptionTransitionStageInTx({ tx, ...parameters, items: [item] })))
            .resolves.toEqual({ status: 'invalid_content' });
        const sharedReplacement = { ...item, recipientKeyEnvelopes: wraps };
        await expect(inTx(tx => applyPluginCollectionAccountEncryptionMigrationInTx({ tx, ...parameters,
            items: [sharedReplacement] }))).resolves.toEqual({ status: 'applied' });
        // The coordinator activates Account mode after the domain adapter; this fixture supplies that established boundary.
        await db.account.update({ where: { id: owner }, data: { encryptionMode: 'e2ee', ...identities[0]!.fields } });
        const census = await inTx(tx => readPluginCollectionAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner, sourceMode: 'e2ee' }));
        expect(census).toMatchObject({ status: 'complete', items: [{ revision: 2, resource: { encryptionMode: 'e2ee' } }] });
        const envelopes = await db.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: row.id } });
        expect(envelopes).toHaveLength(2);
        for (const identity of identities) {
            const envelope = envelopes.find(candidate => candidate.recipientAccountId === identity.accountId)!;
            expect(identity.openDataKey(encodeBase64(envelope.encryptedDataKey), 'collection')).toEqual(new Uint8Array(rowKey));
        }
        const replay = () => inTx(tx => matchPluginCollectionAccountEncryptionMigrationPostStateInTx({
            tx, accountId: owner, toMode: 'e2ee', items: [sharedReplacement],
        }));
        await expect(replay()).resolves.toBe(true);
        const peerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === peer)!;
        const peerEnvelopeAddress = { rowDbId_recipientAccountId: { rowDbId: row.id, recipientAccountId: peer } };
        await db.pluginCollectionKeyEnvelope.update({ where: peerEnvelopeAddress, data: { encryptedDataKey: new Uint8Array([0]) } });
        await expect(replay()).resolves.toBe(false);
        await db.pluginCollectionKeyEnvelope.update({ where: peerEnvelopeAddress, data: { encryptedDataKey: peerEnvelope.encryptedDataKey } });
        const plain = { ...item, expectedRevision: 2, sourceEnvelope: encrypted, targetEnvelope: { t: 'plain' as const, v: {} }, recipientKeyEnvelopes: [] };
        const applyPlain = () => inTx(tx => applyPluginCollectionAccountEncryptionMigrationInTx({
            tx, accountId: owner, fromMode: 'e2ee', toMode: 'plain', items: [plain],
        }));
        const ownerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === owner)!;
        const ownerEnvelopeAddress = { rowDbId_recipientAccountId: { rowDbId: row.id, recipientAccountId: owner } };
        await db.pluginCollectionKeyEnvelope.update({ where: ownerEnvelopeAddress, data: { encryptedDataKey: new Uint8Array([0]) } });
        await expect(inTx(tx => readPluginCollectionAccountEncryptionMigrationInventoryInTx({ tx, accountId: owner, sourceMode: 'e2ee' })))
            .resolves.toMatchObject({ status: 'invalid_content' });
        await expect(applyPlain()).resolves.toEqual({ status: 'invalid_content' });
        expect(await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ revision: 2, contentEnvelope: encrypted });
        await db.pluginCollectionKeyEnvelope.update({ where: ownerEnvelopeAddress, data: { encryptedDataKey: ownerEnvelope.encryptedDataKey } });
        await expect(applyPlain()).resolves.toEqual({ status: 'applied' });
        await db.account.update({ where: { id: owner }, data: { encryptionMode: 'plain', publicKey: null, contentPublicKey: null, contentPublicKeySig: null } });
        expect(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: row.id } })).toBe(0);
        expect(await db.pluginCollectionGrant.count({ where: { rowDbId: row.id } })).toBe(1);
        expect(await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ revision: 3, contentEnvelope: plain.targetEnvelope });
    });

    it("censuses and applies only live rows while retaining a content-free tombstone unchanged", async () => {
        await db.account.create({
            data: {
                id: ACCOUNT_ID,
                encryptionMode: "plain",
                publicKey: null,
                seq: 0,
            },
        });
        const [ref] = await inTx(async (tx) => (
            await materializePluginCollectionContractsFromManifestTx({
                tx,
                manifest: MANIFEST,
            })
        ));
        if (!ref) throw new Error("Expected fixture Collection contract.");
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: ref.pluginId,
                collectionId: ref.collectionId,
                schemaVersion: ref.schemaVersion,
                contractDigest: ref.contractDigest,
            },
        });
        const tombstone = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "a-historical",
                schemaVersion: contract.schemaVersion,
                revision: 9,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: getActivePrismaRuntime().JsonNull,
                deletedAt: new Date("2026-08-12T08:00:00.000Z"),
            },
        });
        const live = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "z-live",
                schemaVersion: contract.schemaVersion,
                revision: 4,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: toPrismaJson({
                    t: "plain",
                    v: {},
                }),
            },
        });
        await db.pluginCollectionProjection.create({
            data: {
                rowDbId: live.id,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: live.rowId,
                fieldId: "status",
                typedEncodedValue: JSON.stringify("open"),
                rowRevision: 4,
            },
        });
        const indexState = await db.pluginCollectionIndexState.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                indexId: "by-status",
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 4,
            },
        });
        const indexEntry = await db.pluginCollectionIndexEntry.create({
            data: {
                indexStateId: indexState.id,
                encodedSortKey: new Uint8Array([1, 2, 3]),
                rowId: live.rowId,
                rowRevision: 4,
            },
        });

        await expect(inTx(async (tx) => (
            await inspectPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                sourceMode: "plain",
            })
        ))).resolves.toEqual({
            status: "complete",
            items: [{
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "z-live",
                revision: 4,
                sourceEnvelope: { t: "plain", v: {} },
                schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
            }],
            rowCount: 1,
            sourceContentBytes: BigInt(
                new TextEncoder().encode(JSON.stringify({
                    t: "plain",
                    v: {},
                })).byteLength,
            ),
        });

        const targetEnvelope = {
            t: "encrypted" as const,
            c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: {
                    type: "dataKey",
                    machineKey: new Uint8Array(32).fill(9),
                },
                payload: {},
                randomBytes: (length) => new Uint8Array(length).fill(7),
            }),
        };
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
        await expect(inTx(async (tx) => (
            await applyPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "plain",
                toMode: "e2ee",
                limits: {
                    participantLimit: 1,
                    encodedByteLimit: 1024n * 1024n,
                },
                directive: {
                    action: "migrate",
                    items: [{
                        pluginId: PLUGIN_ID,
                        collectionId: COLLECTION_ID,
                        rowId: live.rowId,
                        expectedRevision: 4,
                        sourceEnvelope: { t: "plain", v: {} },
                        targetEnvelope,
                        schemaVersion: contract.schemaVersion,
                        contractDigest: contract.contractDigest,
                    }],
                },
            })
        ))).resolves.toEqual({ status: "applied" });
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);

        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: live.id },
            select: { revision: true, contentEnvelope: true },
        })).resolves.toEqual({ revision: 5, contentEnvelope: targetEnvelope });
        await expect(db.pluginCollectionProjection.findFirstOrThrow({
            where: { rowDbId: live.id },
            select: { rowRevision: true },
        })).resolves.toEqual({ rowRevision: 5 });
        await expect(db.pluginCollectionIndexEntry.findUniqueOrThrow({
            where: { id: indexEntry.id },
            select: { rowRevision: true },
        })).resolves.toEqual({ rowRevision: 5 });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: indexState.id },
            select: { indexedThroughRevision: true },
        })).resolves.toEqual({ indexedThroughRevision: 5 });
        await expect(db.accountChange.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID },
            select: { hint: true },
        })).resolves.toEqual({
            hint: {
                pluginDomain: "dataCollection",
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                contractDigest: contract.contractDigest,
                revision: 5,
                full: true,
            },
        });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: tombstone.id },
            select: { id: true, revision: true, deletedAt: true, contentEnvelope: true },
        })).resolves.toEqual({
            id: tombstone.id,
            revision: 9,
            deletedAt: new Date("2026-08-12T08:00:00.000Z"),
            contentEnvelope: null,
        });
    });
});

const IDENTITY_PLUGIN_ID = "example.identity-transition";
const IDENTITY_COLLECTION_ID = "links";

const IDENTITY_MANIFEST = {
    schemaVersion: 2,
    id: IDENTITY_PLUGIN_ID,
    version: "1.0.0",
    displayName: "Mode-derived identity fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: IDENTITY_COLLECTION_ID,
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    linkTag: { type: "string", maxLength: 256 },
                    entryTag: { type: "string", maxLength: 256 },
                    sessionId: { type: "string", maxLength: 256 },
                },
                required: ["linkTag", "entryTag", "sessionId"],
                additionalProperties: false,
            },
            rowIdField: "linkTag",
            serverReadable: ["entryTag", "sessionId"],
            indexes: [{
                id: "by-entry",
                fields: [{ field: "entryTag", direction: "asc" }],
            }],
            // A host relation, exactly as the real mode-derived Collection
            // carries one: the refusal must leave it at the old identity too.
            relations: [{
                id: "session",
                kind: "host",
                field: "sessionId",
                hostKind: "session",
            }],
            identityFields: ["entryTag", "linkTag"],
        }, {
            id: "references",
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    linkedId: { type: "string", maxLength: 256 },
                },
                required: ["id"],
                additionalProperties: false,
            },
            serverReadable: ["linkedId"],
            indexes: [],
            relations: [{
                id: "linked",
                kind: "collection",
                field: "linkedId",
                collectionId: IDENTITY_COLLECTION_ID,
                required: false,
                onDelete: "nullify",
            }],
        }],
    },
} as const;

describe("Collection Account-encryption transition with mode-derived identity", () => {
    async function seedIdentityRow(): Promise<Readonly<{
        rowDbId: string;
        rowId: string;
        projectionId: string;
        indexEntryId: string;
        indexStateId: string;
        relationId: string;
    }>> {
        await db.account.create({
            data: {
                id: ACCOUNT_ID,
                encryptionMode: "plain",
                publicKey: null,
                seq: 0,
            },
        });
        const refs = await inTx(async (tx) => (
            await materializePluginCollectionContractsFromManifestTx({
                tx,
                manifest: IDENTITY_MANIFEST,
            })
        ));
        const ref = refs.find(candidate => candidate.collectionId === IDENTITY_COLLECTION_ID);
        if (!ref) throw new Error("Expected fixture Collection contract.");
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: ref.pluginId,
                collectionId: ref.collectionId,
                schemaVersion: ref.schemaVersion,
                contractDigest: ref.contractDigest,
            },
        });
        const live = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: IDENTITY_PLUGIN_ID,
                collectionId: IDENTITY_COLLECTION_ID,
                rowId: PLAIN_MODE_LINK_TAG,
                schemaVersion: contract.schemaVersion,
                revision: 3,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: toPrismaJson({ t: "plain", v: {} }),
            },
        });
        const projection = await db.pluginCollectionProjection.create({
            data: {
                rowDbId: live.id,
                accountId: ACCOUNT_ID,
                pluginId: IDENTITY_PLUGIN_ID,
                collectionId: IDENTITY_COLLECTION_ID,
                rowId: live.rowId,
                fieldId: "entryTag",
                typedEncodedValue: JSON.stringify(PLAIN_MODE_ENTRY_TAG),
                rowRevision: 3,
            },
        });
        await db.pluginCollectionProjection.create({
            data: {
                rowDbId: live.id, accountId: ACCOUNT_ID, pluginId: IDENTITY_PLUGIN_ID, collectionId: IDENTITY_COLLECTION_ID,
                rowId: live.rowId, fieldId: "sessionId", typedEncodedValue: JSON.stringify("session-1"), rowRevision: 3,
            },
        });
        const indexState = await db.pluginCollectionIndexState.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: IDENTITY_PLUGIN_ID,
                collectionId: IDENTITY_COLLECTION_ID,
                indexId: "by-entry",
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 3,
            },
        });
        const indexEntry = await db.pluginCollectionIndexEntry.create({
            data: {
                indexStateId: indexState.id,
                encodedSortKey: new Uint8Array([4, 5, 6]),
                rowId: live.rowId,
                rowRevision: 3,
            },
        });
        const relation = await db.pluginCollectionRelation.create({
            data: {
                accountId: ACCOUNT_ID,
                sourceRowDbId: live.id,
                sourcePluginId: IDENTITY_PLUGIN_ID,
                sourceCollectionId: IDENTITY_COLLECTION_ID,
                sourceRowId: live.rowId,
                relationId: "session",
                targetKind: "host:session",
                targetRowId: "session-1",
                sourceRevision: 3,
            },
        });
        return {
            rowDbId: live.id,
            rowId: live.rowId,
            projectionId: projection.id,
            indexEntryId: indexEntry.id,
            indexStateId: indexState.id,
            relationId: relation.id,
        };
    }

    it("moves live and deleted addresses with their derived query data and verifies exact replay", async () => {
        const seeded = await seedIdentityRow();
        const live = await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: seeded.rowDbId } });
        const oldDeletedId = "C".repeat(42) + "B";
        const targetLiveId = "D".repeat(42) + "C";
        const targetDeletedId = "E".repeat(42) + "C";
        const targetEntryTag = "F".repeat(42) + "C";
        const deletedAt = new Date("2026-08-16T00:00:00.000Z");
        const deleted = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID, pluginId: live.pluginId, collectionId: live.collectionId,
                rowId: oldDeletedId, revision: 6, schemaVersion: live.schemaVersion, contractId: live.contractId,
                contractDigest: live.contractDigest, contentEnvelope: getActivePrismaRuntime().JsonNull, deletedAt,
            },
        });
        // A 43-character row ID stays stable when its contract does not declare it as an identity field.
        const referenceContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId: live.pluginId, collectionId: "references" },
        });
        const reference = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID, pluginId: live.pluginId, collectionId: referenceContract.collectionId,
                rowId: "G".repeat(42) + "A", revision: 1, schemaVersion: referenceContract.schemaVersion,
                contractId: referenceContract.id, contractDigest: referenceContract.contractDigest,
                contentEnvelope: { t: "plain", v: {} },
            },
        });
        await db.pluginCollectionProjection.create({
            data: {
                rowDbId: reference.id, accountId: ACCOUNT_ID, pluginId: reference.pluginId, collectionId: reference.collectionId,
                rowId: reference.rowId, fieldId: "linkedId", typedEncodedValue: JSON.stringify(live.rowId), rowRevision: 1,
            },
        });
        const link = await db.pluginCollectionRelation.create({
            data: {
                accountId: ACCOUNT_ID, sourceRowDbId: reference.id, sourcePluginId: reference.pluginId,
                sourceCollectionId: reference.collectionId, sourceRowId: reference.rowId, relationId: "linked",
                targetKind: "collection", targetPluginId: live.pluginId, targetCollectionId: live.collectionId,
                targetRowId: live.rowId, sourceRevision: 1,
            },
        });
        const retired = await db.pluginCollectionRelation.create({
            data: { ...link, id: "retired-link", deletedAt },
        });
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ACCOUNT_ID }));
        const targetEnvelope = {
            t: "encrypted" as const,
            c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                material: { type: "dataKey", machineKey: new Uint8Array(32).fill(3) },
                payload: {},
                randomBytes: (length) => new Uint8Array(length).fill(5),
            }),
        };
        const inventory = await inTx(tx => readPluginCollectionAccountEncryptionMigrationInventoryInTx({
            tx, accountId: ACCOUNT_ID, sourceMode: "plain",
        }));
        expect(inventory).toMatchObject({
            status: "complete",
            items: [
                { rowId: live.rowId, projection: { entryTag: PLAIN_MODE_ENTRY_TAG } },
                { rowId: oldDeletedId, revision: 6, sourceEnvelope: null, projection: {} },
                { rowId: reference.rowId, projection: { linkedId: live.rowId } },
            ],
        });
        if (inventory.status !== "complete") throw new Error("Expected conversion inventory.");
        const items = inventory.items.map(({ pluginId, collectionId, rowId, revision, schemaVersion, contractDigest }) => ({
            pluginId, collectionId, rowId, expectedRevision: revision, schemaVersion, contractDigest,
            targetEnvelope: rowId === oldDeletedId ? null : targetEnvelope,
            ...(rowId === live.rowId ? {
                targetRowId: targetLiveId,
                targetProjection: { entryTag: targetEntryTag, sessionId: "session-1" },
            } : rowId === oldDeletedId ? {
                targetRowId: targetDeletedId,
            } : {
                targetProjection: { linkedId: targetLiveId },
            }),
        }));
        const context = { accountId: ACCOUNT_ID, fromMode: "plain" as const, toMode: "e2ee" as const };
        const apply = (replacements: typeof items) => inTx(tx => applyPluginCollectionAccountEncryptionMigrationInTx({
            tx, ...context, items: replacements,
        }));
        await expect(apply(items.slice(0, 1))).resolves.toEqual({ status: "migration_incomplete" });
        await expect(apply(items.map(item => item.rowId === oldDeletedId ? { ...item, targetRowId: targetLiveId } : item)))
            .resolves.toEqual({ status: "migration_incomplete" });
        await expect(apply(items.map(item => item.rowId === reference.rowId ? {
            ...item, targetProjection: { linkedId: targetDeletedId },
        } : item))).resolves.toEqual({ status: "invalid_content" });
        await expect(apply(items)).resolves.toEqual({ status: "applied" });

        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: live.id } }))
            .resolves.toMatchObject({ rowId: targetLiveId, revision: 4, contentEnvelope: targetEnvelope });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: deleted.id } }))
            .resolves.toMatchObject({ rowId: targetDeletedId, revision: 7, contentEnvelope: null, deletedAt });
        await expect(db.pluginCollectionProjection.findUniqueOrThrow({ where: { id: seeded.projectionId } }))
            .resolves.toMatchObject({ rowId: targetLiveId, rowRevision: 4, typedEncodedValue: JSON.stringify(targetEntryTag) });
        await expect(db.pluginCollectionIndexEntry.findMany({ where: { indexStateId: seeded.indexStateId } }))
            .resolves.toMatchObject([{ rowId: targetLiveId, rowRevision: 4 }]);
        await expect(db.pluginCollectionRelation.findMany({ where: { sourceRowDbId: live.id, deletedAt: null } }))
            .resolves.toMatchObject([{ sourceRowId: targetLiveId, sourceRevision: 4 }]);
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: reference.id } }))
            .resolves.toMatchObject({ rowId: reference.rowId, revision: 2 });
        await expect(db.pluginCollectionRelation.findUniqueOrThrow({ where: { id: link.id } }))
            .resolves.toMatchObject({ sourceRowId: reference.rowId, sourceRevision: 2, targetRowId: targetLiveId });
        await expect(db.pluginCollectionRelation.findUnique({ where: { id: retired.id } })).resolves.toBeNull();
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({ where: { id: seeded.indexStateId } }))
            .resolves.toMatchObject({ indexedThroughRevision: 4 });
        await assertPluginCollectionUsageTotalsMatchRows(ACCOUNT_ID);
        await expect(inTx(tx => matchPluginCollectionAccountEncryptionMigrationPostStateInTx({
            tx, accountId: ACCOUNT_ID, toMode: "e2ee", items,
        }))).resolves.toBe(true);
        await expect(inTx(tx => matchPluginCollectionAccountEncryptionMigrationPostStateInTx({
            tx, accountId: ACCOUNT_ID, toMode: "e2ee",
            items: items.map(item => ({ ...item, expectedRevision: item.expectedRevision - 1 })),
        }))).resolves.toBe(false);

        await db.account.update({ where: { id: ACCOUNT_ID }, data: { encryptionMode: "e2ee" } });
        const reverse = items.map(({ rowId, targetRowId, expectedRevision, ...item }) => ({
            ...item,
            rowId: targetRowId ?? rowId,
            expectedRevision: expectedRevision + 1,
            targetEnvelope: rowId === oldDeletedId ? null : { t: "plain" as const, v: {} },
            ...(rowId === live.rowId ? {
                targetRowId: rowId,
                targetProjection: { entryTag: PLAIN_MODE_ENTRY_TAG, sessionId: "session-1" },
            } : rowId === oldDeletedId ? {
                targetRowId: rowId,
            } : {
                targetProjection: { linkedId: live.rowId },
            }),
        }));
        await expect(inTx(tx => applyPluginCollectionAccountEncryptionMigrationInTx({
            tx, accountId: ACCOUNT_ID, fromMode: "e2ee", toMode: "plain", items: reverse,
        }))).resolves.toEqual({ status: "applied" });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: live.id } }))
            .resolves.toMatchObject({ rowId: live.rowId, revision: 5, contentEnvelope: { t: "plain", v: {} } });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: deleted.id } }))
            .resolves.toMatchObject({ rowId: deleted.rowId, revision: 8, contentEnvelope: null, deletedAt });
        await expect(db.pluginCollectionRelation.findUniqueOrThrow({ where: { id: link.id } }))
            .resolves.toMatchObject({ sourceRowId: reference.rowId, sourceRevision: 3, targetRowId: live.rowId });
    });

    it("refuses to activate a mode transition it cannot relocate, leaving every row, projection and index entry untouched", async () => {
        const seeded = await seedIdentityRow();
        const targetEnvelope = {
            t: "encrypted" as const,
            c: sealPluginCollectionPrivatePayloadV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: { type: "dataKey", machineKey: new Uint8Array(32).fill(3) },
                payload: {},
                randomBytes: (length) => new Uint8Array(length).fill(5),
            }),
        };
        const row = await db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: seeded.rowDbId },
            select: { schemaVersion: true, contractDigest: true },
        });

        await expect(inTx(async (tx) => (
            await applyPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "plain",
                toMode: "e2ee",
                limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n },
                directive: {
                    action: "migrate",
                    items: [{
                        pluginId: IDENTITY_PLUGIN_ID,
                        collectionId: IDENTITY_COLLECTION_ID,
                        rowId: seeded.rowId,
                        expectedRevision: 3,
                        sourceEnvelope: { t: "plain", v: {} },
                        targetEnvelope,
                        schemaVersion: row.schemaVersion,
                        contractDigest: row.contractDigest,
                    }],
                },
            })
        ))).resolves.toEqual({ status: "invalid_content" });

        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: seeded.rowDbId },
            select: { rowId: true, revision: true, contentEnvelope: true },
        })).resolves.toEqual({
            rowId: PLAIN_MODE_LINK_TAG,
            revision: 3,
            contentEnvelope: { t: "plain", v: {} },
        });
        await expect(db.pluginCollectionProjection.findUniqueOrThrow({
            where: { id: seeded.projectionId },
            select: { rowId: true, typedEncodedValue: true, rowRevision: true },
        })).resolves.toEqual({
            rowId: PLAIN_MODE_LINK_TAG,
            typedEncodedValue: JSON.stringify(PLAIN_MODE_ENTRY_TAG),
            rowRevision: 3,
        });
        await expect(db.pluginCollectionIndexEntry.findUniqueOrThrow({
            where: { id: seeded.indexEntryId },
            select: { rowId: true, rowRevision: true },
        })).resolves.toEqual({ rowId: PLAIN_MODE_LINK_TAG, rowRevision: 3 });
        await expect(db.pluginCollectionIndexState.findUniqueOrThrow({
            where: { id: seeded.indexStateId },
            select: { indexedThroughRevision: true },
        })).resolves.toEqual({ indexedThroughRevision: 3 });
        await expect(db.pluginCollectionRelation.findUniqueOrThrow({
            where: { id: seeded.relationId },
            select: { sourceRowId: true, sourceRevision: true, deletedAt: true },
        })).resolves.toEqual({
            sourceRowId: PLAIN_MODE_LINK_TAG,
            sourceRevision: 3,
            deletedAt: null,
        });
        await expect(db.accountChange.count({ where: { accountId: ACCOUNT_ID } }))
            .resolves.toBe(0);
    });

    it("refuses the emptiness assertion and the stage validation for the same live rows", async () => {
        const seeded = await seedIdentityRow();
        const row = await db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: seeded.rowDbId },
            select: { schemaVersion: true, contractDigest: true },
        });
        await expect(inTx(async (tx) => (
            await applyPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "plain",
                toMode: "e2ee",
                limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n },
                directive: { action: "assert_empty" },
            })
        ))).resolves.toEqual({ status: "invalid_content" });
        await expect(inTx(async (tx) => (
            await validatePluginCollectionAccountEncryptionTransitionStageInTx({
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "plain",
                toMode: "e2ee",
                limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n },
                items: [{
                    pluginId: IDENTITY_PLUGIN_ID,
                    collectionId: IDENTITY_COLLECTION_ID,
                    rowId: seeded.rowId,
                    expectedRevision: 3,
                    sourceEnvelope: { t: "plain", v: {} },
                    targetEnvelope: { t: "plain", v: {} },
                    schemaVersion: row.schemaVersion,
                    contractDigest: row.contractDigest,
                }],
            })
        ))).resolves.toEqual({ status: "invalid_content" });
        await expect(inTx(async (tx) => (
            await inspectPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                sourceMode: "plain",
            })
        ))).resolves.toEqual({
            status: "invalid_content",
            row: {
                pluginId: IDENTITY_PLUGIN_ID,
                collectionId: IDENTITY_COLLECTION_ID,
                rowId: PLAIN_MODE_LINK_TAG,
            },
        });
    });

    it("still transitions a tombstoned mode-derived row, which holds no recomputable address", async () => {
        const seeded = await seedIdentityRow();
        await db.pluginCollectionIndexEntry.delete({ where: { id: seeded.indexEntryId } });
        await db.pluginCollectionProjection.delete({ where: { id: seeded.projectionId } });
        await db.pluginCollectionRow.update({
            where: { id: seeded.rowDbId },
            data: {
                deletedAt: new Date("2026-08-16T00:00:00.000Z"),
                contentEnvelope: getActivePrismaRuntime().JsonNull,
            },
        });
        await expect(inTx(async (tx) => (
            await applyPluginCollectionAccountEncryptionTransitionInTx({
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "plain",
                toMode: "e2ee",
                limits: { participantLimit: 8, encodedByteLimit: 1024n * 1024n },
                directive: { action: "assert_empty" },
            })
        ))).resolves.toEqual({ status: "applied" });
    });
});
