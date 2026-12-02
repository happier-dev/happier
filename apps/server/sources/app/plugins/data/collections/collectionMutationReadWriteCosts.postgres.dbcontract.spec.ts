import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { recordDriverStatements } from "@/testkit/driverStatements";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from "./contracts";
import { mutatePluginCollection } from "./mutation";
import { backfillPluginCollectionUsageTotalsInTx } from "./usageTotals";

const statements = vi.hoisted(() => [] as string[]);

vi.mock("@/storage/prismaClientConstruction", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/prismaClientConstruction")>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
            }),
    };
});

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, "i").test(sql));
}

function deletesFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*DELETE\\s+FROM\\s+"(?:public"\\.)?"?${table}"`, "i").test(sql));
}

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Plugin collection mutation read/delete costs (PostgreSQL)", () => {
    let accountId: string;
    let contractRef: Awaited<ReturnType<typeof materializePluginCollectionContractsFromManifestTx>>[number];
    const pluginId = `acme.collection-cost.${randomUUID().slice(0, 8)}`;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
        const manifest = {
            schemaVersion: 2,
            id: pluginId,
            version: "1.0.0",
            displayName: "Collection cost",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: "items",
                    schemaVersion: 1,
                    rowIdField: "id",
                    schema: {
                        type: "object",
                        properties: {
                            id: { type: "string", maxLength: 64 },
                            body: { type: "string", maxLength: 64 },
                            status: { type: "string", enum: ["open", "closed"] },
                            score: { type: "number" },
                        },
                        required: ["id", "body", "status", "score"],
                        additionalProperties: false,
                    },
                    serverReadable: ["id", "status", "score"],
                    indexes: [
                        { id: "by-status", fields: [{ field: "status", direction: "asc" }] },
                        { id: "by-score", fields: [{ field: "score", direction: "desc" }] },
                    ],
                }],
            },
        };
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        contractRef = refs[0]!;
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain", seq: 0 } });
        accountId = account.id;
        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId,
                desiredVersion: "1.0.0",
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: [...refs],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId,
                pluginId,
                version: "1.0.0",
                archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                normalizedManifest: manifest,
                collectionContracts: [...refs],
                uiSlots: [],
            },
        });
        await inTx(async tx => {
            await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId, contracts: refs });
            await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
        });
    });

    afterAll(async () => {
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await db.pluginCollectionContract.deleteMany({ where: { pluginId } }).catch(() => {});
        await shutdownDbClient();
    });

    it("reads previous index entries once and skips projection/index deletes on brand-new creates, and collapses index deletes on update", async () => {
        const authentication = createPresentUserSessionAccessAuthentication();
        const writerContext = { schemaVersion: contractRef.schemaVersion, contractDigest: contractRef.contractDigest };
        statements.length = 0;
        const created = await mutatePluginCollection({
            accountId,
            authentication,
            request: {
                pluginId,
                collectionId: "items",
                writerContext,
                operations: Array.from({ length: 5 }, (_, i) => ({
                    kind: "put" as const,
                    rowId: `item-${i}`,
                    expectedRevision: "absent" as const,
                    expectedAbsenceEpoch: 0,
                    content: { t: "plain" as const, v: { body: "hello" } },
                    projection: { id: `item-${i}`, status: "open", score: i },
                })),
            },
        });
        expect(created.status).toBe("updated");
        expect(readsFrom("PluginCollectionIndexEntry").length, `IndexEntry SELECTs on create: ${readsFrom("PluginCollectionIndexEntry").length}`).toBeLessThanOrEqual(1);
        expect(deletesFrom("PluginCollectionProjection").length, `Projection DELETEs on create: ${deletesFrom("PluginCollectionProjection").length}`).toBe(0);
        expect(deletesFrom("PluginCollectionIndexEntry").length, `IndexEntry DELETEs on create: ${deletesFrom("PluginCollectionIndexEntry").length}`).toBe(0);

        statements.length = 0;
        const updated = await mutatePluginCollection({
            accountId,
            authentication,
            request: {
                pluginId,
                collectionId: "items",
                writerContext,
                operations: [{
                    kind: "put",
                    rowId: "item-0",
                    expectedRevision: 1,
                    content: { t: "plain", v: { body: "updated" } },
                    projection: { id: "item-0", status: "closed", score: 99 },
                }],
            },
        });
        expect(updated.status).toBe("updated");
        expect(readsFrom("PluginCollectionIndexEntry").length, `IndexEntry SELECTs on update: ${readsFrom("PluginCollectionIndexEntry").length}`).toBe(1);
        expect(deletesFrom("PluginCollectionIndexEntry").length, `IndexEntry DELETEs on update: ${deletesFrom("PluginCollectionIndexEntry").length}`).toBe(1);
    });
});
