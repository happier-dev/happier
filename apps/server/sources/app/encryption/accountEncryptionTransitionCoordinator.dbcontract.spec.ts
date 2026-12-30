import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    sealPluginCollectionPrivatePayloadV1,
} from "@happier-dev/protocol";
import type { Prisma } from "@prisma/client";

import { materializePluginCollectionContractsFromManifestTx } from "@/app/plugins/data/collections/contracts";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

import {
    acquireAccountEncryptionTransitionCoordinatorFenceInTx,
    finalizeAccountEncryptionTransitionCoordinatorInTx,
} from "./accountEncryptionTransitionCoordinator";

type ContractProvider = "postgres" | "mysql";

const createdAccountIds = new Set<string>();
const createdPluginIds = new Set<string>();

function resolveContractProvider(): ContractProvider {
    const raw = String(
        process.env.HAPPIER_DB_PROVIDER
        ?? process.env.HAPPY_DB_PROVIDER
        ?? "postgres",
    ).trim().toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported Account transition contract provider: ${raw}`);
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new TypeError("Fixture JSON must be serializable.");
    }
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

function uniquePluginId(): string {
    const pluginId = `example.transition-native-${randomUUID().split("-").join("")}`;
    createdPluginIds.add(pluginId);
    return pluginId;
}

function collectionManifest(pluginId: string) {
    return {
        schemaVersion: 2,
        id: pluginId,
        version: "1.0.0",
        displayName: "Account transition native contract fixture",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        contributes: {
            accountCollections: [{
                id: "tasks",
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
}

async function createCollectionContract(pluginId: string) {
    const manifest = collectionManifest(pluginId);
    const [ref] = await inTx(async (tx) => (
        await materializePluginCollectionContractsFromManifestTx({
            tx,
            manifest,
        })
    ));
    if (!ref) throw new Error("Expected native Collection contract.");
    return await db.pluginCollectionContract.findFirstOrThrow({
        where: {
            pluginId: ref.pluginId,
            collectionId: ref.collectionId,
            schemaVersion: ref.schemaVersion,
            contractDigest: ref.contractDigest,
        },
        select: {
            id: true,
            pluginId: true,
            collectionId: true,
            schemaVersion: true,
            contractDigest: true,
        },
    });
}

async function cleanupFixtures(): Promise<void> {
    const accountIds = [...createdAccountIds];
    createdAccountIds.clear();
    if (accountIds.length > 0) {
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
    }
    const pluginIds = [...createdPluginIds];
    createdPluginIds.clear();
    if (pluginIds.length > 0) {
        await db.pluginCollectionContract.deleteMany({
            where: { pluginId: { in: pluginIds } },
        });
    }
}

describe("Account encryption transition Collection native database contract", () => {
    const provider = resolveContractProvider();
    let dbConnected = false;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) {
            throw new Error("Missing DATABASE_URL for DB contract test.");
        }
        if (provider === "mysql") {
            await initDbMysql();
        } else {
            initDbPostgres();
        }
        await db.$connect();
        dbConnected = true;
    });

    afterEach(async () => {
        await cleanupFixtures();
    });

    afterAll(async () => {
        await cleanupFixtures();
        if (dbConnected) {
            await db.$disconnect();
        }
    });

    it(`refuses an omitted live Collection row during Account conversion on ${provider} without mutating a live Collection row`, async () => {
        const accountId = `account-transition-live-${randomUUID()}`;
        createdAccountIds.add(accountId);
        const pluginId = uniquePluginId();
        await db.account.create({
            data: {
                id: accountId,
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
        });
        const contract = await createCollectionContract(pluginId);
        const row = await db.pluginCollectionRow.create({
            data: {
                accountId,
                pluginId,
                collectionId: contract.collectionId,
                rowId: "live-row",
                schemaVersion: contract.schemaVersion,
                revision: 4,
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
            select: { id: true },
        });
        await db.pluginCollectionProjection.create({
            data: {
                rowDbId: row.id,
                accountId,
                pluginId,
                collectionId: contract.collectionId,
                rowId: "live-row",
                fieldId: "status",
                typedEncodedValue: JSON.stringify("open"),
                rowRevision: 4,
            },
        });

        await expect(inTx(async (tx) => {
            const fence = await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, accountId);
            if (fence.status !== "ready") throw new Error(fence.status);
            return finalizeAccountEncryptionTransitionCoordinatorInTx({
                fence,
                tx,
                accountId,
                fromMode: "e2ee",
                toMode: "plain",
                ordinaryCollectionMigration: { fromMode: "e2ee", items: [] },
                contentKey: { kind: "preserve" },
                accountChangeHint: { source: "native-contract" },
            });
        })).resolves.toEqual({ status: "collections_migration_incomplete" });

        await expect(db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: { encryptionMode: true, seq: true },
        })).resolves.toEqual({ encryptionMode: "e2ee", seq: 0 });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({
            where: { id: row.id },
            select: { revision: true, contentEnvelope: true },
        })).resolves.toEqual({
            revision: 4,
            contentEnvelope: expect.objectContaining({ t: "encrypted" }),
        });
        await expect(db.accountChange.count({ where: { accountId } })).resolves.toBe(0);
    });

    it(`allows only a content-free tombstone through Account conversion on ${provider}`, async () => {
        const accountId = `account-transition-tombstone-${randomUUID()}`;
        createdAccountIds.add(accountId);
        const pluginId = uniquePluginId();
        await db.account.create({
            data: {
                id: accountId,
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
        });
        const contract = await createCollectionContract(pluginId);
        const deletedAt = new Date("2026-08-12T12:00:00.000Z");
        const tombstone = await db.pluginCollectionRow.create({
            data: {
                accountId,
                pluginId,
                collectionId: contract.collectionId,
                rowId: "historical-row",
                schemaVersion: contract.schemaVersion,
                revision: 9,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: getActivePrismaRuntime().JsonNull,
                deletedAt,
            },
            select: { id: true },
        });

        await expect(inTx(async (tx) => {
            const fence = await acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, accountId);
            if (fence.status !== "ready") throw new Error(fence.status);
            return finalizeAccountEncryptionTransitionCoordinatorInTx({
                fence,
                tx,
                accountId,
                fromMode: "e2ee",
                toMode: "plain",
                ordinaryCollectionMigration: { fromMode: "e2ee", items: [] },
                contentKey: { kind: "preserve" },
                accountChangeHint: { source: "native-contract" },
            });
        })).resolves.toMatchObject({
            status: "applied",
            mode: "plain",
            cursor: 1,
            version: 1,
        });

        await expect(db.account.findUniqueOrThrow({
            where: { id: accountId },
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
        await expect(db.accountChange.findMany({
            where: { accountId },
            select: { cursor: true, kind: true, entityId: true, hint: true },
        })).resolves.toEqual([{
            cursor: 1,
            kind: "account",
            entityId: "self",
            hint: { source: "native-contract" },
        }]);
    });
});
