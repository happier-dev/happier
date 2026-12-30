import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    sealPluginCollectionPrivatePayloadV1,
} from "@happier-dev/protocol";
import type { Prisma } from "@prisma/client";

import { materializePluginCollectionContractsFromManifestTx } from "@/app/plugins/data/collections/contracts";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

import {
    acquireAccountEncryptionTransitionCoordinatorFenceInTx,
    finalizeAccountEncryptionTransitionCoordinatorInTx,
} from "./accountEncryptionTransitionCoordinator";

const ACCOUNT_ID = "account-transition-coordinator";
const PLUGIN_ID = "example.transition-coordinator";
const COLLECTION_ID = "tasks";

const MANIFEST = {
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: "1.0.0",
    displayName: "Collection transition coordinator fixture",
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
            indexes: [],
        }],
    },
} as const;

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError("Fixture JSON must be serializable.");
    return JSON.parse(encoded) as Prisma.InputJsonValue;
}

describe("Account encryption transition coordinator Collection participant", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-transition-coordinator-",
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
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginCollectionCandidatePreparationStage.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createCollectionContract() {
        const [ref] = await inTx(async (tx) => (
            await materializePluginCollectionContractsFromManifestTx({
                tx,
                manifest: MANIFEST,
            })
        ));
        if (!ref) throw new Error("Expected Collection contract.");
        return await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: ref.pluginId,
                collectionId: ref.collectionId,
                schemaVersion: ref.schemaVersion,
                contractDigest: ref.contractDigest,
            },
        });
    }
    it("aborts the Account mode flip when the Collection inventory omits a live row", async () => {
        await db.account.create({
            data: {
                id: ACCOUNT_ID,
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
        });
        const contract = await createCollectionContract();
        const row = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "live-row",
                schemaVersion: contract.schemaVersion,
                revision: 1,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: toPrismaJson({
                    t: "encrypted",
                    c: sealPluginCollectionPrivatePayloadV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: {
                            type: "dataKey",
                            machineKey: new Uint8Array(32).fill(7),
                        },
                        payload: {},
                        randomBytes: (length) => new Uint8Array(length).fill(3),
                    }),
                }),
            },
        });
        await db.pluginCollectionProjection.create({
            data: {
                rowDbId: row.id,
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: row.rowId,
                fieldId: "status",
                typedEncodedValue: JSON.stringify("open"),
                rowRevision: 1,
            },
        });

        await expect(inTx(async (tx) => {
            const fence = await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, ACCOUNT_ID);
            if (fence.status !== "ready") throw new Error(fence.status);
            return finalizeAccountEncryptionTransitionCoordinatorInTx({
                fence,
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "e2ee",
                toMode: "plain",
                ordinaryCollectionMigration: { fromMode: "e2ee", items: [] },
                contentKey: { kind: "preserve" },
                accountChangeHint: { source: "coordinator-test" },
            });
        })).resolves.toEqual({ status: "collections_migration_incomplete" });

        await expect(db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { encryptionMode: true, seq: true },
        })).resolves.toEqual({ encryptionMode: "e2ee", seq: 0 });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: row.id },
            select: { revision: true, contentEnvelope: true },
        })).resolves.toEqual({
            revision: 1,
            contentEnvelope: expect.objectContaining({ t: "encrypted" }),
        });
    });

    it("allows a content-free historical Collection tombstone without changing its identity, revision, or deletion time", async () => {
        await db.account.create({
            data: {
                id: ACCOUNT_ID,
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
        });
        const contract = await createCollectionContract();
        const deletedAt = new Date("2026-08-12T12:00:00.000Z");
        const tombstone = await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId: "historical-row",
                schemaVersion: contract.schemaVersion,
                revision: 9,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: getActivePrismaRuntime().JsonNull,
                deletedAt,
            },
        });

        await expect(inTx(async (tx) => {
            const fence = await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, ACCOUNT_ID);
            if (fence.status !== "ready") throw new Error(fence.status);
            return finalizeAccountEncryptionTransitionCoordinatorInTx({
                fence,
                tx,
                accountId: ACCOUNT_ID,
                fromMode: "e2ee",
                toMode: "plain",
                ordinaryCollectionMigration: { fromMode: "e2ee", items: [] },
                contentKey: { kind: "preserve" },
                accountChangeHint: { source: "coordinator-test" },
            });
        })).resolves.toMatchObject({
            status: "applied",
            mode: "plain",
        });

        await expect(db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { encryptionMode: true, seq: true },
        })).resolves.toEqual({ encryptionMode: "plain", seq: 1 });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: tombstone.id },
            select: { id: true, revision: true, deletedAt: true, contentEnvelope: true },
        })).resolves.toEqual({
            id: tombstone.id,
            revision: 9,
            deletedAt,
            contentEnvelope: null,
        });
    });

});
