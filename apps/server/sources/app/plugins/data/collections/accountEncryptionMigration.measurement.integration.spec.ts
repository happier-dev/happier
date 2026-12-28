import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sealPluginCollectionPrivatePayloadV1 } from "@happier-dev/protocol";
import { admitAccountWritePolicy, convertPluginCollectionIdentityTagV1, derivePluginCollectionIdentityTagV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";

import { readDatabaseTransactionTimeoutsFromEnv } from "@/config/databaseTransactions";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { applyPluginCollectionAccountEncryptionMigrationInTx, readPluginCollectionAccountEncryptionMigrationInventoryInTx } from "./accountEncryptionTransition";
import { materializePluginCollectionContractsFromManifestTx, readMaterializedPluginCollectionContract } from "./contracts";
import { buildPluginCollectionIndexEntries } from "./mutation";
import { backfillPluginCollectionUsageTotalsInTx } from "./usageTotals";

const ENABLED = process.env.HAPPIER_COLLECTION_ENCRYPTION_MEASURE === "1";
const ROW_COUNT = 5_000;
const accountId = "collection-mode-measurement";
const pluginId = "example.collection-mode-measurement";
const collectionId = "records";
const manifest = {
    schemaVersion: 2,
    id: pluginId,
    version: "1.0.0",
    displayName: "Collection migration measurement",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: collectionId,
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    label: { type: "string", maxLength: 256 },
                    note: { type: "string", maxLength: 256 },
                },
                required: ["id", "label", "note"],
                additionalProperties: false,
            },
            identityFields: ["id"],
            serverReadable: ["label"],
            indexes: [{ id: "by-label", fields: [{ field: "label", direction: "asc" }] }],
        }],
    },
} as const;

describe.skipIf(!ENABLED)("5,000-row indexed Collection Account switch", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "collection-encryption-measurement-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        if (!harness) return;
        try {
            await db.account.deleteMany({ where: { id: accountId } });
            await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
        } finally {
            await harness.close();
        }
    });

    it("lists, seals and relocates every address within the configured database deadline", async () => {
        await db.account.create({ data: { id: accountId, encryptionMode: "plain", seq: 0 } });
        await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contractRow = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId, collectionId } });
        const contract = readMaterializedPluginCollectionContract(contractRow);
        const state = await db.pluginCollectionIndexState.create({
            data: {
                accountId, pluginId, collectionId, contractId: contractRow.id, contractDigest: contractRow.contractDigest,
                indexId: "by-label", buildState: "ready", indexedThroughRevision: 1,
            },
        });
        const fixtures = Array.from({ length: ROW_COUNT }, (_, ordinal) => {
            const rowId = derivePluginCollectionIdentityTagV1({
                accountEncryptionMode: "plain", material: null,
                pluginId, collectionId, field: "id", components: [String(ordinal)],
            });
            return {
                id: `measure${String(ordinal).padStart(10, "0")}`,
                accountId, pluginId, collectionId, contractId: contractRow.id, contractDigest: contractRow.contractDigest,
                schemaVersion: contractRow.schemaVersion, rowId, revision: 1,
                contentEnvelope: { t: "plain", v: { note: `Private plugin note ${ordinal}` } },
            };
        });
        const projections = fixtures.map(({ id, rowId }, ordinal) => ({
            rowDbId: id, rowId, accountId, pluginId, collectionId, fieldId: "label", rowRevision: 1,
            typedEncodedValue: JSON.stringify(`group-${ordinal % 20}`),
        }));
        const entries = projections.flatMap(({ rowId, typedEncodedValue }, ordinal) => buildPluginCollectionIndexEntries({
            resolved: { contract, contractId: contractRow.id, encryptionMode: "plain", indexStates: [state] },
            rowId,
            revision: fixtures[ordinal]!.revision,
            projection: { label: JSON.parse(typedEncodedValue) },
        }));
        for (const chunk of portableQueryChunks({ values: fixtures, bindingsPerValue: 12 })) {
            await db.pluginCollectionRow.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: projections, bindingsPerValue: 11 })) {
            await db.pluginCollectionProjection.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 5 })) {
            await db.pluginCollectionIndexEntry.createMany({ data: [...chunk] });
        }
        await inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId }));

        const startedAt = performance.now();
        const inventory = await inTx(tx => readPluginCollectionAccountEncryptionMigrationInventoryInTx({ tx, accountId, sourceMode: "plain" }));
        const inventoryMs = performance.now() - startedAt;
        if (inventory.status !== "complete") throw new Error("Expected complete Collection inventory");
        expect(inventory.items).toHaveLength(ROW_COUNT);
        const inventoryBytes = Buffer.byteLength(JSON.stringify({ items: inventory.items }));

        const material = { type: "legacy" as const, secret: new Uint8Array(32).fill(17) };
        const targetAccountEncryptionMode = "e2ee";
        const writePolicy = admitAccountWritePolicy({ mode: targetAccountEncryptionMode, accountScopedWriteV2At: null });
        const sealingStartedAt = performance.now();
        const items = inventory.items.map(({ pluginId, collectionId, rowId, revision, schemaVersion, contractDigest, sourceEnvelope }) => {
            if (sourceEnvelope?.t !== "plain") throw new Error("Expected a plain Collection row");
            return {
                pluginId, collectionId, rowId, expectedRevision: revision, schemaVersion, contractDigest,
                targetRowId: convertPluginCollectionIdentityTagV1({ tag: rowId, targetAccountEncryptionMode, material }),
                targetEnvelope: {
                    t: "encrypted" as const,
                    c: sealPluginCollectionPrivatePayloadV1({ writePolicy, material, payload: sourceEnvelope.v, randomBytes }),
                },
            };
        });
        const sealMs = performance.now() - sealingStartedAt;
        const requestBytes = Buffer.byteLength(JSON.stringify({ collections: items }));

        const applyStartedAt = performance.now();
        const result = await inTx(tx => applyPluginCollectionAccountEncryptionMigrationInTx({
            tx, accountId, fromMode: "plain", toMode: "e2ee", items,
        }));
        const applyMs = performance.now() - applyStartedAt;
        expect(result).toEqual({ status: "applied" });
        expect(await db.pluginCollectionRow.count({ where: { accountId, revision: 2 } })).toBe(ROW_COUNT);
        expect(await db.pluginCollectionIndexEntry.count({ where: { indexStateId: state.id, rowRevision: 2 } })).toBe(ROW_COUNT);
        const provider = getDbProviderFromEnv(process.env, "postgres");
        console.info("Collection Account switch measurement", {
            provider, rows: ROW_COUNT, inventoryMs, inventoryBytes, sealMs, applyMs, requestBytes,
            txTimeoutMs: readDatabaseTransactionTimeoutsFromEnv(process.env, provider).timeoutMs,
        });
    }, 120_000);
});
