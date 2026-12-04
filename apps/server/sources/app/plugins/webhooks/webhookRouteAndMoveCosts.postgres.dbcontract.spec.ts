import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizePluginReleaseFactsV1 } from "@happier-dev/protocol";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { DISCORD_HOME_GATEWAY_CONTRIBUTION } from "@happier-dev/plugins-channel-discord/home-gateway";
import { initEncrypt } from "@/modules/encrypt";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { recordDriverStatements } from "@/testkit/driverStatements";
import { movePendingPluginWebhookDeliveriesV1 } from "./deliveryStore";
import { ensureDiscordGatewayWebhookRouteV1, readDiscordGatewayRouteWithActiveBindingV1, resolveActivePluginWebhookEndpointV1 } from "./routeStore";
import { DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1 } from "./routingKind";
import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";

const SERVER_IDENTITY_ID = "srv_webhookRouteMoveCosts1";
const INSTALLATION_ID = "webhook-route-move-installation";
const PLUGIN_ID = "acme.webhook-route-move-costs";
const VERSION = "1.0.0";
const NOW = new Date("2026-08-10T00:00:00.000Z");
const statements: string[] = [];

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, "i").test(sql));
}

function updatesTo(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*UPDATE\\s+"(?:public"\\.)?"?${table}"`, "i").test(sql));
}

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("plugin webhook route and movePending costs (PostgreSQL)", () => {
    let accountId: string;
    let machineId: string;
    let routeId: string;
    let endpointId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", SERVER_IDENTITY_ID);
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://happier.example");
        vi.stubEnv("HANDY_MASTER_SECRET", "plugin-webhook-route-move-cost-key");
        await initEncrypt();
        initDbPostgres({
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        });
        await db.$connect();
        accountId = (await db.account.create({ data: { encryptionMode: "plain" } })).id;
        machineId = (await db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                metadata: "{}",
                installationId: INSTALLATION_ID,
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        })).id;
        const release = normalizePluginReleaseFactsV1({
            ref: { pluginId: PLUGIN_ID, version: VERSION },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: {
                schemaVersion: 2, id: PLUGIN_ID, version: VERSION, displayName: "Webhook route move costs",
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
        await db.accountPluginRelease.create({
            data: {
                accountId, pluginId: PLUGIN_ID, version: VERSION,
                archiveDigestSha256: release.archiveDigestSha256,
                normalizedManifest: release.normalizedManifest,
                collectionContracts: release.collectionContracts,
                uiSlots: release.uiSlots,
                packageAssetArchive: release.packageAssetArchive,
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId, pluginId: PLUGIN_ID, desiredVersion: VERSION, enabled: true, offlineUiHosting: "disabled", writableCollections: [],
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId, machineId, serverIdentityId: SERVER_IDENTITY_ID, materializationId: "mat-new",
                pluginId: PLUGIN_ID, version: VERSION, portableRelease: true, sourceClass: "registryPackage",
                archiveDigestSha256: release.archiveDigestSha256,
                uiArtifacts: [], trustState: "trusted", enabled: true, observedAt: NOW,
            },
        });

        routeId = `rt_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        endpointId = `ep_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        await db.pluginWebhookRoute.create({
            data: {
                id: routeId,
                opaqueRouteId: routeId,
                routingKind: "accountEndpoint",
                verifierKind: "github_hmac_sha256_v1",
                enabled: true,
            },
        });
        await db.pluginWebhookEndpoint.create({
            data: {
                id: endpointId,
                accountId,
                pluginId: PLUGIN_ID,
                webhookContributionId: "receive",
                handlerActionId: "handle",
                sourceInstanceId: endpointId,
                routeId,
                routingKind: "accountEndpoint",
                setupKind: "accountEndpointV1",
                targetMachineId: machineId,
                targetMachineInstallationId: INSTALLATION_ID,
                targetMaterializationId: "mat-new",
                targetPluginVersion: VERSION,
                enabled: true,
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: routeId },
            data: { accountEndpointId: endpointId },
        });

        const stored = createPluginWebhookStoredEnvelopeV1({
            account: { publicKey: null, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null },
            content: {
                v: 1, receivedAtMs: NOW.getTime(), contentType: "application/json", headers: [],
                rawBodyBytes: 2, rawBodyBase64: "e30=", verified: { verifier: "capabilityUrl_v1", providerDeliveryId: "move-cost" },
            },
        });
        if (!stored.ok) throw new Error("Expected plaintext envelope");

        await db.pluginWebhookDelivery.createMany({
            data: Array.from({ length: 25 }, (_, i) => ({
                id: `del_${String(i).padStart(4, "0")}_${randomUUID().slice(0, 8)}`,
                accountId,
                endpointId,
                routeId,
                deliveryIdentityDigest: `digest-${i}-${randomUUID().slice(0, 8)}`,
                verifierKind: "github_hmac_sha256_v1",
                endpointRevision: 1,
                endpointWebhookContributionId: "receive",
                endpointHandlerActionId: "handle",
                endpointSourceInstanceId: endpointId,
                payloadKind: "plain",
                wireVersion: 1,
                payloadVersion: 1,
                state: "queued",
                revision: 1,
                receivedAt: NOW,
                metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                nextAttemptAt: NOW,
                attemptCount: 0,
                payloadBytes: BigInt(stored.payloadBytes),
                payload: stored.envelope,
                targetMachineId: machineId,
                targetMachineInstallationId: INSTALLATION_ID,
                targetMaterializationId: "mat-old",
                targetPluginId: PLUGIN_ID,
                targetPluginVersion: VERSION,
            })),
        });
    });

    afterAll(async () => {
        try {
            if (accountId) {
                await db.pluginWebhookDelivery.deleteMany({ where: { accountId } });
                await db.pluginWebhookEndpoint.deleteMany({ where: { accountId } });
                if (routeId) await db.pluginWebhookRoute.deleteMany({ where: { id: routeId } });
                await db.pluginMachineMaterialization.deleteMany({ where: { accountId } });
                await db.accountPluginIntent.deleteMany({ where: { accountId } });
                await db.accountPluginRelease.deleteMany({ where: { accountId } });
                await db.machine.deleteMany({ where: { accountId } });
                await db.account.deleteMany({ where: { id: accountId } });
            }
        } finally {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        }
    });

    it("reads only the active routingKind relation in resolveActivePluginWebhookEndpointV1", async () => {
        statements.length = 0;
        const resolved = await resolveActivePluginWebhookEndpointV1({
            routeId,
            routingKind: "accountEndpoint",
        });
        expect(resolved?.endpointId).toBe(endpointId);
        expect(readsFrom("PluginWebhookEndpoint").length, `Endpoint SELECTs: ${readsFrom("PluginWebhookEndpoint").length}`).toBe(1);
    });

    it("probes Discord Gateway demand in one SELECT and ignores retained revoked bindings", async () => {
        const contribution = DISCORD_HOME_GATEWAY_CONTRIBUTION;
        const route = (await ensureDiscordGatewayWebhookRouteV1(contribution))!;
        const bindingId = formatPluginWebhookEndpointIdV1(randomBytes(16));
        try {
            await db.pluginWebhookEndpoint.create({ data: {
                id: bindingId, accountId, routeId: route.routeId, routingKind: route.routingKind,
                pluginId: contribution.pluginId, webhookContributionId: contribution.localId,
                setupKind: DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1, providerInstallationId: randomUUID(),
            } });
            statements.length = 0;
            await expect(readDiscordGatewayRouteWithActiveBindingV1(contribution)).resolves.toEqual(route);
            expect(readsFrom("PluginWebhookRoute")).toHaveLength(1);
            expect(statements).toHaveLength(1);

            await db.pluginWebhookEndpoint.update({ where: { id: bindingId }, data: { enabled: false, revokedAt: NOW } });
            statements.length = 0;
            await expect(readDiscordGatewayRouteWithActiveBindingV1(contribution)).resolves.toBeNull();
            expect(readsFrom("PluginWebhookRoute")).toHaveLength(1);
            expect(statements).toHaveLength(1);
        } finally {
            await db.pluginWebhookEndpoint.deleteMany({ where: { id: bindingId } });
            await db.pluginWebhookRoute.delete({ where: { id: route.routeId } });
        }
    });

    it("batches pending delivery target updates into one UPDATE in movePendingPluginWebhookDeliveriesV1", async () => {
        statements.length = 0;
        const moved = await movePendingPluginWebhookDeliveriesV1({
            accountId,
            webhookEndpointId: endpointId,
            endpointRevision: 1,
            targetMaterialization: { machineId, materializationId: "mat-new", pluginId: PLUGIN_ID },
            pageSize: 50,
        });
        expect(moved).toMatchObject({ moved: 25, skippedClaimed: 0, done: true });
        expect(updatesTo("PluginWebhookDelivery").length, `Delivery UPDATEs: ${updatesTo("PluginWebhookDelivery").length}`).toBe(1);
    });
});
