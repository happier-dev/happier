import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { formatPluginWebhookEndpointIdV1, normalizePluginReleaseFactsV1 } from "@happier-dev/protocol";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient, type PrismaClientType } from "@/storage/db";
import { createDbMaintenanceClient } from "@/storage/prismaClientConstruction";
import { recordDriverStatements } from "@/testkit/driverStatements";

import { authenticateCurrentPluginMaterializationCallerV1 } from "../availability/callerMaterialization";
import { createPluginAvailabilityOperations } from "../availability/operations";

import { claimPluginWebhookDeliveryV1 } from "./claimStore";
import { admitPluginWebhookDeliveryV1 } from "./deliveryStore";
import { PLUGIN_WEBHOOK_ENDPOINT_PAYLOAD_BYTES_V1 } from "./policy";
import { readPluginWebhookAccountStatusV1 } from "./statusStore";
import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";

const SERVER_IDENTITY_ID = "srv_webhookDeliveryCosts1";
const INSTALLATION_ID = "webhook-delivery-costs-installation";
const PLUGIN_ID = "acme.webhook-costs";
const VERSION = "1.0.0";
const NOW = new Date("2026-08-10T00:00:00.000Z");

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("plugin webhook delivery costs on PostgreSQL", () => {
    const statements: string[] = [];
    const routeIds: string[] = [];
    let accountId: string;
    let machineId: string;
    let client: PrismaClientType | undefined;
    let originalTransaction: typeof db.$transaction | undefined;
    let originalQueryRaw: typeof db.$queryRaw | undefined;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", SERVER_IDENTITY_ID);
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://happier.example");
        initDbPostgres();
        client = await createDbMaintenanceClient("postgres", undefined, {
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        });
        const tracedClient = client;
        originalTransaction = db.$transaction;
        db.$transaction = new Proxy(originalTransaction, {
            apply(_target, _receiver, args) {
                return Reflect.apply(tracedClient.$transaction, tracedClient, args);
            },
        });

        originalQueryRaw = db.$queryRaw;
        db.$queryRaw = new Proxy(originalQueryRaw, {
            apply(_target, _receiver, args) {
                return Reflect.apply(tracedClient.$queryRaw, tracedClient, args);
            },
        });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        accountId = account.id;
        const machine = await db.machine.create({ data: {
            id: randomUUID(),
            accountId,
            metadata: "{}",
            installationId: INSTALLATION_ID,
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        machineId = machine.id;
        const release = normalizePluginReleaseFactsV1({
            ref: { pluginId: PLUGIN_ID, version: VERSION },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: {
                schemaVersion: 2, id: PLUGIN_ID, version: VERSION, displayName: "Webhook costs",
                engines: { happier: "^1.0.0" },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: "./dist/index.js" },
                contributes: {
                    actions: [{
                        id: "handle", title: "Receive webhook", scopes: ["global"], surfaces: ["plugin"],
                        dangerLevel: "safe", execution: { target: "daemon" },
                    }],
                    webhooks: [{
                        id: "receive", title: "Receive webhook",
                        verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                        handlerAction: { localId: "handle" },
                    }],
                },
            },
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${"b".repeat(64)}`, resources: [] },
        });
        await db.accountPluginRelease.create({ data: {
            accountId,
            pluginId: PLUGIN_ID,
            version: VERSION,
            archiveDigestSha256: release.archiveDigestSha256,
            normalizedManifest: release.normalizedManifest,
            collectionContracts: release.collectionContracts,
            uiSlots: release.uiSlots,
            packageAssetArchive: release.packageAssetArchive,
        } });
        await db.pluginMachineMaterialization.create({ data: {
            accountId, machineId, serverIdentityId: SERVER_IDENTITY_ID, materializationId: "materialization",
            pluginId: PLUGIN_ID, version: VERSION, portableRelease: true, sourceClass: "registryPackage",
            archiveDigestSha256: release.archiveDigestSha256,
            uiArtifacts: [], trustState: "trusted", enabled: true, observedAt: NOW,
        } });
    });

    afterAll(async () => {
        if (originalTransaction) db.$transaction = originalTransaction;
        if (originalQueryRaw) db.$queryRaw = originalQueryRaw;
        try {
            if (!accountId) return;
            await db.pluginWebhookDelivery.deleteMany({ where: { accountId } });
            await db.pluginWebhookEndpoint.deleteMany({ where: { accountId } });
            await db.pluginWebhookRoute.deleteMany({ where: { id: { in: routeIds } } });
            await db.pluginMachineMaterialization.deleteMany({ where: { accountId } });
            await db.accountPluginIntent.deleteMany({ where: { accountId } });
            await db.accountPluginRelease.deleteMany({ where: { accountId } });
            await db.accountChange.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId } });
            await db.account.delete({ where: { id: accountId } });
        } finally {
            await client?.$disconnect();
            await shutdownDbClient();
            vi.unstubAllEnvs();
        }
    });

    async function createEndpoint(installationId = INSTALLATION_ID) {
        const id = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({ data: {
            opaqueRouteId: id, verifierKind: "capabilityUrl_v1", routingKind: "accountEndpoint",
        } });
        routeIds.push(route.id);
        return await db.pluginWebhookEndpoint.create({ data: {
            id, routeId: route.id, accountId, pluginId: PLUGIN_ID, routingKind: "accountEndpoint",
            setupKind: "capabilityUrlV1", sourceInstanceId: id, webhookContributionId: "receive", handlerActionId: "handle",
            targetMachineId: machineId, targetMachineInstallationId: installationId,
            targetMaterializationId: "materialization", targetPluginVersion: VERSION,
        } });
    }

    it("admits through one quota census and still enforces the endpoint byte limit", async () => {
        const endpoint = await createEndpoint();
        const stored = createPluginWebhookStoredEnvelopeV1({
            account: { publicKey: null, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null },
            content: {
                v: 1, receivedAtMs: NOW.getTime(), contentType: "application/json", headers: [],
                rawBodyBytes: 2, rawBodyBase64: "e30=", verified: { verifier: "capabilityUrl_v1", providerDeliveryId: "delivery-cost-fixture" },
            },
        });
        if (!stored.ok) throw new Error("Expected a plaintext test envelope");
        const admit = () => admitPluginWebhookDeliveryV1({
            endpointId: endpoint.id, routeId: endpoint.routeId, expectedEndpointRevision: endpoint.revision,
            verifierKind: "capabilityUrl_v1", deliveryIdentityDigest: randomBytes(32).toString("hex"), stored, now: NOW,
        });

        statements.length = 0;
        const first = await admit();
        expect(first.kind).toBe("admitted");
        if (first.kind !== "admitted") throw new Error("Expected durable admission");
        const quotaReads = statements.filter(sql => sql.includes('"PluginWebhookDelivery"') && /\b(?:COUNT|SUM)\s*\(/i.test(sql));
        try {
            await db.pluginWebhookDelivery.update({
                where: { id: first.deliveryId },
                data: { payloadBytes: PLUGIN_WEBHOOK_ENDPOINT_PAYLOAD_BYTES_V1 },
            });
            await expect(admit()).resolves.toEqual({ kind: "quotaExceeded" });
            expect(quotaReads).toHaveLength(1);
        } finally {
            await db.pluginWebhookDelivery.delete({ where: { id: first.deliveryId } });
        }
    });

    it("checks the due head once before admitting its lease", async () => {
        await db.accountPluginIntent.create({ data: {
            accountId, pluginId: PLUGIN_ID, desiredVersion: VERSION, enabled: true,
            offlineUiHosting: "disabled", writableCollections: [],
        } });
        const endpoint = await createEndpoint();
        const verifier = "github_hmac_sha256_v1";
        await db.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: { verifierKind: verifier } });
        const stored = createPluginWebhookStoredEnvelopeV1({
            account: { publicKey: null, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null },
            content: {
                v: 1, receivedAtMs: NOW.getTime(), contentType: null,
                headers: [{ name: "x-github-event", value: "issues" }], rawBodyBytes: 0, rawBodyBase64: "",
                verified: { verifier, providerDeliveryId: "claim-fixture", eventType: "issues", credentialVersionId: "credential" },
            },
        });
        if (!stored.ok) throw new Error("Expected a plaintext test envelope");
        const delivery = await db.pluginWebhookDelivery.create({ data: {
            endpointId: endpoint.id, accountId, routeId: endpoint.routeId,
            deliveryIdentityDigest: randomBytes(32).toString("hex"), verifierKind: verifier,
            targetMachineId: machineId, targetMachineInstallationId: INSTALLATION_ID,
            targetMaterializationId: "materialization", targetPluginId: PLUGIN_ID, targetPluginVersion: VERSION,
            endpointRevision: endpoint.revision, endpointWebhookContributionId: "receive",
            endpointHandlerActionId: "handle", endpointSourceInstanceId: endpoint.id,
            payloadKind: "plain", payload: stored.envelope, payloadBytes: BigInt(stored.payloadBytes),
            wireVersion: 1, payloadVersion: 1, state: "queued", nextAttemptAt: NOW,
            metadataDeleteAt: new Date(NOW.getTime() + 60_000), receivedAt: NOW,
        } });
        try {
            statements.length = 0;
            await expect(claimPluginWebhookDeliveryV1({
                accountId, machine: { machineId, machineInstallationId: INSTALLATION_ID }, now: NOW,
            })).resolves.toMatchObject({ kind: "delivery", deliveryId: delivery.id });
            const reads = statements.filter(sql => /^\s*SELECT\b/i.test(sql)
                && /\bFROM\s+"(?:public"\.)?"?PluginMachineMaterialization"/i.test(sql));
            expect(reads).toHaveLength(1);
            const claim = () => claimPluginWebhookDeliveryV1({
                accountId, machine: { machineId, machineInstallationId: INSTALLATION_ID }, now: NOW,
            });
            statements.length = 0;
            await expect(claim()).resolves.toMatchObject({ kind: "none", retryAfterMs: 120_000 });
            const deliveryReads = statements.filter(sql => /^\s*SELECT\b/i.test(sql)
                && /\bFROM\s+"(?:public"\.)?"?PluginWebhookDelivery"/i.test(sql));
            expect(deliveryReads).toHaveLength(2);
            await db.pluginWebhookDelivery.update({ where: { id: delivery.id }, data: {
                state: "queued", leaseExpiresAt: null, nextAttemptAt: new Date(NOW.getTime() + 10_000),
            } });
            await expect(claim()).resolves.toMatchObject({ kind: "none", retryAfterMs: 10_000 });
        } finally {
            await db.pluginWebhookDelivery.delete({ where: { id: delivery.id } });
        }
    });

    it("looks up the exact materialization once for a signed caller", async () => {
        const authenticate = (installationId: string) => authenticateCurrentPluginMaterializationCallerV1({
            accountId,
            caller: { pluginId: PLUGIN_ID, machineId, materializationId: "materialization" },
            publisher: { machineId, installationId },
            requiredMachineOperationCapability: "pluginWebhookClaim",
        });
        statements.length = 0;
        await expect(authenticate(INSTALLATION_ID)).resolves.toEqual({ pluginId: PLUGIN_ID });
        const reads = statements.filter(sql => /^\s*SELECT\b/i.test(sql)
            && /\bFROM\s+"(?:public"\.)?"?PluginMachineMaterialization"/i.test(sql));
        await expect(authenticate("stale-installation")).resolves.toBeNull();
        expect(reads).toHaveLength(1);
    });

    it("reads the release and its Account cursor in one statement", async () => {
        const { readRelease } = createPluginAvailabilityOperations();
        const input = { release: { pluginId: PLUGIN_ID, version: VERSION } };
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } });
        statements.length = 0;
        await expect(readRelease({ accountId, input })).resolves.toMatchObject({
            availabilityCursor: account.seq, facts: { ref: input.release },
        });
        const reads = statements.filter(sql => /^\s*SELECT\b/i.test(sql)
            && (sql.includes('"Account"') || sql.includes('"AccountPluginRelease"')));
        await expect(readRelease({ accountId: randomUUID(), input })).rejects.toMatchObject({
            code: "plugin_account_not_found",
        });
        await expect(readRelease({ accountId, input: { release: { ...input.release, version: "0.1.0" } } })).rejects.toMatchObject({
            code: "plugin_release_not_found",
        });
        expect(reads).toHaveLength(1);
    });

    it("uses fixed target reads for a page and rejects endpoints frozen to a stale installation", async () => {
        const current = await Promise.all(Array.from({ length: 12 }, () => createEndpoint()));
        const stale = await createEndpoint("stale-installation");
        statements.length = 0;
        const result = await readPluginWebhookAccountStatusV1({
            accountId, input: { pageSize: 100, deadLetterPageSize: 0 }, now: NOW,
        });
        const status = new Map(result.endpoints.map(row => [row.webhookEndpointId, row.targetStatus]));
        expect(current.map(endpoint => status.get(endpoint.id))).toEqual(current.map(() => "current"));
        expect(status.get(stale.id)).toBe("unavailable");
        expect(statements.filter(sql => /^\s*SELECT\b/i.test(sql) && /\bFROM\s+"(?:public"\.)?"?(?:Machine|PluginMachineMaterialization|AccountPluginRelease)"/i.test(sql))).toHaveLength(3);
    });
});
