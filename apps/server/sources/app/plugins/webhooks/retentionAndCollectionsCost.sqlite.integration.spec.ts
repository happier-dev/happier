import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { purgeExpiredPluginWebhookDeliveriesV1 } from "./retention";
import {
    materializePluginCollectionContractsFromManifestTx,
} from "@/app/plugins/data/collections/contracts";
import {
    promotePluginCollectionCandidatePreparationInTx,
} from "@/app/plugins/data/collections/candidatePreparation";
import { backfillPluginCollectionUsageTotalsInTx } from "@/app/plugins/data/collections/usageTotals";

const PLUGIN_ID = "example.w37d-collection";
const COLLECTION_ID = "tasks";
const SOURCE_MANIFEST = {
    schemaVersion: 2,
    id: PLUGIN_ID,
    version: "1.0.0",
    displayName: "W37D Collection Fixture",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: COLLECTION_ID,
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                    title: { type: "string", maxLength: 256 },
                },
                required: ["id", "status", "title"],
                additionalProperties: false,
            },
            serverReadable: ["id", "status", "title"],
            indexes: [],
            relations: [],
        }],
    },
} as const;

const WIDENED_MANIFEST = {
    ...SOURCE_MANIFEST,
    version: "2.0.0",
    contributes: {
        accountCollections: [{
            ...SOURCE_MANIFEST.contributes.accountCollections[0],
            schema: {
                ...SOURCE_MANIFEST.contributes.accountCollections[0].schema,
                properties: {
                    ...SOURCE_MANIFEST.contributes.accountCollections[0].schema.properties,
                    title: { type: "string", maxLength: 512 },
                },
            },
        }],
    },
} as const;

describe("W37-D webhooks retention & collection promotion SQL cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w37d-ret-col-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("batches 40 accounts x 3 plugins webhook retention purge into <= 24 SQL / <= 2 TX while isolating inconsistent accounts", async () => {
        const now = new Date("2026-08-10T00:00:00.000Z");
        const plugins = ["acme.alpha", "acme.beta", "acme.gamma"] as const;
        const readyAccounts: string[] = [];

        const accountRows: Array<{ id: string; publicKey: string | null; encryptionMode: string }> = [];
        for (let a = 0; a < 40; a += 1) {
            const id = `ret-acc-${String(a).padStart(2, "0")}`;
            readyAccounts.push(id);
            accountRows.push({ id, publicKey: `pk-${id}`, encryptionMode: "plain" });
        }
        const inconsistentAccountId = "ret-acc-inconsistent";
        accountRows.push({ id: inconsistentAccountId, publicKey: null, encryptionMode: "e2ee" });
        await db.account.createMany({ data: accountRows });

        const routeRows: Array<{ id: string; opaqueRouteId: string; verifierKind: string; routingKind: string }> = [];
        const endpointRows: Array<Record<string, unknown>> = [];
        const deliveryRows: Array<Record<string, unknown>> = [];

        let seq = 0;
        for (const accountId of [...readyAccounts, inconsistentAccountId]) {
            const pluginList = accountId === inconsistentAccountId ? [plugins[0]] : plugins;
            for (const pluginId of pluginList) {
                seq += 1;
                const routeId = `route-${seq}`;
                const endpointId = `ep-${seq}`;
                routeRows.push({
                    id: routeId,
                    opaqueRouteId: `opaque-${seq}`,
                    verifierKind: "github_hmac_sha256_v1",
                    routingKind: "accountEndpoint",
                });
                endpointRows.push({
                    id: endpointId,
                    accountId,
                    pluginId,
                    webhookContributionId: "events",
                    handlerActionId: "handle",
                    sourceInstanceId: `src-${seq}`,
                    ensureIdempotencyKey: `idem-${seq}`,
                    ensureRequestFingerprint: String(seq).padStart(64, "0"),
                    setupKind: "accountEndpointV1",
                    routeId,
                    routingKind: "accountEndpoint",
                    targetMachineId: "m-1",
                    targetMachineInstallationId: "i-1",
                    targetMaterializationId: "mat-1",
                    targetPluginVersion: "1.0.0",
                });
                const isPayload = seq % 2 === 1;
                deliveryRows.push({
                    id: `del-${seq}`,
                    endpointId,
                    accountId,
                    routeId,
                    deliveryIdentityDigest: String(seq).padStart(64, "a"),
                    verifierKind: "github_hmac_sha256_v1",
                    targetMachineId: "m-1",
                    targetMachineInstallationId: "i-1",
                    targetMaterializationId: "mat-1",
                    targetPluginId: pluginId,
                    targetPluginVersion: "1.0.0",
                    endpointRevision: 0,
                    endpointWebhookContributionId: "events",
                    endpointHandlerActionId: "handle",
                    endpointSourceInstanceId: `src-${seq}`,
                    payloadKind: "plain",
                    payload: isPayload ? { t: "plain", v: { seq } } : undefined,
                    payloadBytes: isPayload ? 64n : 0n,
                    wireVersion: 1,
                    payloadVersion: 1,
                    state: isPayload ? "dead_letter" : "succeeded",
                    nextAttemptAt: now,
                    succeededAt: isPayload ? null : now,
                    deadLetteredAt: isPayload ? now : null,
                    payloadPurgeAt: isPayload ? now : null,
                    metadataDeleteAt: isPayload ? new Date(now.getTime() + 86_400_000) : now,
                    receivedAt: now,
                });
            }
        }
        await db.pluginWebhookRoute.createMany({ data: routeRows });
        await db.pluginWebhookEndpoint.createMany({ data: endpointRows as never });
        await db.pluginWebhookDelivery.createMany({ data: deliveryRows as never });
        const { result, summary } = await captureSqlTelemetry(() =>
            purgeExpiredPluginWebhookDeliveriesV1({ now, batchSize: 500 }),
        );

        expect(result).toEqual({
            payloadsPurged: 60,
            metadataDeleted: 60,
            tombstonesDeleted: 0,
        });

        // Inconsistent account delivery must remain untouched with no AccountChange.
        const untouched = await db.pluginWebhookDelivery.findFirstOrThrow({
            where: { accountId: inconsistentAccountId },
            select: { payloadBytes: true },
        });
        expect(untouched.payloadBytes).toBe(64n);
        expect(await db.accountChange.count({ where: { accountId: inconsistentAccountId } })).toBe(0);

        // Every ready account has 3 distinct monotonic pluginDomain changes matching Account.seq.
        const changes = await db.accountChange.findMany({
            where: { accountId: { in: readyAccounts }, kind: "pluginDomain" },
            orderBy: [{ accountId: "asc" }, { cursor: "asc" }],
            select: { accountId: true, entityId: true, cursor: true, hint: true },
        });
        expect(changes).toHaveLength(120);
        const accounts = await db.account.findMany({
            where: { id: { in: readyAccounts } },
            select: { id: true, seq: true },
        });
        const seqByAccount = new Map(accounts.map((a) => [a.id, a.seq]));
        for (const accountId of readyAccounts) {
            const accountChanges = changes.filter((c) => c.accountId === accountId);
            expect(accountChanges).toHaveLength(3);
            expect(accountChanges.map((c) => c.cursor)).toEqual([1, 2, 3]);
            expect(seqByAccount.get(accountId)).toBe(3);
            expect(accountChanges.map((c) => c.entityId).sort()).toEqual([
                "pluginDomain/acme.alpha/webhook",
                "pluginDomain/acme.beta/webhook",
                "pluginDomain/acme.gamma/webhook",
            ]);
        }

        expect(summary!.sqlCount).toBeLessThanOrEqual(24);
        expect(summary!.txCount).toBeLessThanOrEqual(2);
    });

    it("promotes same-contract and schema-widened collections with 0 contentEnvelope reads and rejects mismatched rows", async () => {
        const accountId = `col-acc-${randomUUID()}`;
        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: "plain" } });

        const [source] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: SOURCE_MANIFEST }));
        const [widened] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: WIDENED_MANIFEST }));
        if (!source || !widened) throw new Error("Expected contracts");

        const sourceContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: source.pluginId,
                collectionId: source.collectionId,
                schemaVersion: source.schemaVersion,
                contractDigest: source.contractDigest,
            },
        });
        const widenedContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: widened.pluginId,
                collectionId: widened.collectionId,
                schemaVersion: widened.schemaVersion,
                contractDigest: widened.contractDigest,
            },
        });

        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId: PLUGIN_ID,
                desiredVersion: "1.0.0",
                enabled: true,
                writableCollections: [source],
            },
        });

        // Seed 220 rows (> default maxBatchRows=100) with 3 KB blobs each.
        const largeBlob = "x".repeat(3_000);
        const rows = Array.from({ length: 220 }, (_, i) => ({
            accountId,
            pluginId: PLUGIN_ID,
            collectionId: COLLECTION_ID,
            rowId: `row-${String(i).padStart(4, "0")}`,
            schemaVersion: source.schemaVersion,
            revision: 1,
            contractId: sourceContract.id,
            contractDigest: source.contractDigest,
            contentEnvelope: { t: "plain", v: { id: `row-${i}`, status: "open", title: largeBlob } },
        }));
        await db.pluginCollectionRow.createMany({ data: rows });
        await inTx((tx) => backfillPluginCollectionUsageTotalsInTx({ tx, accountId }));

        const currentIntent = await db.accountPluginIntent.findUniqueOrThrow({
            where: { accountId_pluginId: { accountId, pluginId: PLUGIN_ID } },
        });

        // Helper to intercept tx.pluginCollectionRow calls and verify 0 contentEnvelope selections.
        const spyCollectionRowCalls = async (fn: (tx: Parameters<typeof promotePluginCollectionCandidatePreparationInTx>[0]["tx"]) => Promise<unknown>) => {
            const selects: Array<{ op: string; select?: Record<string, unknown> }> = [];
            return await inTx(async (tx) => {
                const proxiedTx = new Proxy(tx, {
                    get(target, prop, receiver) {
                        if (prop !== "pluginCollectionRow") return Reflect.get(target, prop, receiver);
                        return new Proxy(target.pluginCollectionRow, {
                            get(model, method, modelReceiver) {
                                if (method === "findMany" || method === "findFirst") {
                                    return (...args: unknown[]) => {
                                        const first = args[0] as { select?: Record<string, unknown> } | undefined;
                                        selects.push({ op: String(method), select: first?.select });
                                        return (model[method] as (...a: unknown[]) => unknown)(...args);
                                    };
                                }
                                return Reflect.get(model, method, modelReceiver);
                            },
                        });
                    },
                });
                await fn(proxiedTx);
                return selects;
            });
        };

        // 1. Same-contract promotion: 0 contentEnvelope reads, 1 scalar findFirst.
        const { result: sameSelects, summary: sameSummary } = await captureSqlTelemetry(() =>
            spyCollectionRowCalls((tx) =>
                promotePluginCollectionCandidatePreparationInTx({
                    tx,
                    accountId,
                    pluginId: PLUGIN_ID,
                    currentIntent,
                    targetReleaseVersion: "1.0.1",
                    targetContracts: [source],
                }),
            ),
        );
        expect(sameSelects.filter((s) => s.select?.contentEnvelope)).toHaveLength(0);
        expect(sameSelects).toHaveLength(1);
        expect(sameSelects[0]?.op).toBe("findFirst");

        // 2. Mismatch detection on same-contract (one row with wrong contractDigest): must throw.
        const firstRow = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId, rowId: "row-0150" },
            select: { id: true },
        });
        await db.pluginCollectionRow.update({
            where: { id: firstRow.id },
            data: { contractDigest: widened.contractDigest },
        });
        await expect(inTx((tx) =>
            promotePluginCollectionCandidatePreparationInTx({
                tx,
                accountId,
                pluginId: PLUGIN_ID,
                currentIntent,
                targetReleaseVersion: "1.0.1",
                targetContracts: [source],
            }),
        )).rejects.toMatchObject({ code: "collection_writer_contract_not_ready" });

        // Restore digest, test mismatch on schema-widening (wrong contractId / schemaVersion).
        await db.pluginCollectionRow.update({
            where: { id: firstRow.id },
            data: { contractId: widenedContract.id, schemaVersion: widened.schemaVersion, contractDigest: widened.contractDigest },
        });
        await expect(inTx((tx) =>
            promotePluginCollectionCandidatePreparationInTx({
                tx,
                accountId,
                pluginId: PLUGIN_ID,
                currentIntent,
                targetReleaseVersion: "2.0.0",
                targetContracts: [widened],
            }),
        )).rejects.toMatchObject({ code: "collection_writer_contract_not_ready" });

        // Restore exact source ref, then verify schema-widening succeeds with 0 contentEnvelope reads!
        await db.pluginCollectionRow.update({
            where: { id: firstRow.id },
            data: { contractId: sourceContract.id, schemaVersion: source.schemaVersion, contractDigest: source.contractDigest },
        });
        const { result: widenSelects, summary: widenSummary } = await captureSqlTelemetry(() =>
            spyCollectionRowCalls((tx) =>
                promotePluginCollectionCandidatePreparationInTx({
                    tx,
                    accountId,
                    pluginId: PLUGIN_ID,
                    currentIntent,
                    targetReleaseVersion: "2.0.0",
                    targetContracts: [widened],
                }),
            ),
        );
        expect(widenSelects.filter((s) => s.select?.contentEnvelope)).toHaveLength(0);
        expect(widenSelects.filter((s) => s.op === "findFirst")).toHaveLength(1);
        expect(widenSelects.length).toBeLessThanOrEqual(2);
        expect(widenSelects[0]?.op).toBe("findFirst");
        expect(await db.pluginCollectionRow.count({
            where: { accountId, contractId: widenedContract.id, contractDigest: widened.contractDigest },
        })).toBe(220);
    });
});
