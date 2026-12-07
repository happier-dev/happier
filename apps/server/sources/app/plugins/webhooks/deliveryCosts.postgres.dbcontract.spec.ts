import { createHmac, randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ARTIFACT_PLAIN_DATA_KEY_MARKER, GENERAL_PLUGIN_PERMISSION_SUBJECT_V1, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, REVIEW_COMMENT_DIRECT_WRITE_SCOPE_V1, formatPluginWebhookEndpointIdV1, normalizePluginReleaseFactsV1 } from "@happier-dev/protocol";
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, createPluginUiArtifactArchiveV1, encodePluginUiArtifactArchiveBodyV1 } from "@happier-dev/protocol/plugins/ui";
import { encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { initEncrypt } from "@/modules/encrypt";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { prismaRuntime } from "@/storage/prisma";
import { recordDriverStatements } from "@/testkit/driverStatements";
import { createSignedPluginInstallationPublisherHeader } from "@/testkit/pluginInstallationPublisherTestkit";

import { authenticateCurrentPluginMaterializationCallerV1 } from "../availability/callerMaterialization";
import { createPluginAvailabilityOperations } from "../availability/operations";
import { createPluginPermissionGrantOperations } from "../permissions/operations";
import { registerPluginPermissionGrantRoutes } from "../permissions/routes";

import { claimPluginWebhookDeliveryV1, PLUGIN_WEBHOOK_MAX_ATTEMPTS_V1 } from "./claimStore";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import { resolveCurrentPluginWebhookTargetTxV1 } from "./currentTarget";
import { admitPluginWebhookDeliveryV1 } from "./deliveryStore";
import { ingestPluginWebhookV1 } from "./ingest";
import { PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1, PLUGIN_WEBHOOK_ENDPOINT_PAYLOAD_BYTES_V1 } from "./policy";
import { purgeExpiredPluginWebhookDeliveriesV1 } from "./retention";
import { resolvePluginWebhookRetryDelayMsV1 } from "./retryPolicy";
import { readPluginWebhookAccountStatusV1 } from "./statusStore";
import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";

const SERVER_IDENTITY_ID = "srv_webhookDeliveryCosts1";
const INSTALLATION_ID = "webhook-delivery-costs-installation";
const PLUGIN_ID = "acme.webhook-costs";
const VERSION = "1.0.0";
const NOW = new Date("2026-08-10T00:00:00.000Z");
const statements = vi.hoisted(() => [] as string[]);
const quotaStatement = vi.hoisted(() => ({ current: null as { query: string; params: string } | null }));

vi.mock("@/storage/prismaClientConstruction", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/prismaClientConstruction")>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(statement => {
                    statements.push(statement.query);
                    if (statement.query.includes("AS endpoint_quota")) quotaStatement.current = statement;
                }),
            }),
    };
});

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, "i").test(sql));
}

function createStoredDeliveryFixture(receivedAt: Date) {
    const stored = createPluginWebhookStoredEnvelopeV1({
        account: { publicKey: null, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null },
        content: {
            v: 1, receivedAtMs: receivedAt.getTime(), contentType: "application/json", headers: [],
            rawBodyBytes: 2, rawBodyBase64: "e30=", verified: { verifier: "capabilityUrl_v1", providerDeliveryId: "webhook-cost-fixture" },
        },
    });
    if (!stored.ok) throw new Error("Expected a plaintext test envelope");
    return stored;
}

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("plugin webhook delivery costs on PostgreSQL", () => {
    const routeIds: string[] = [];
    let accountId: string;
    let machineId: string;
    const keyPair = tweetnacl.sign.keyPair();

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", SERVER_IDENTITY_ID);
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://happier.example");
        vi.stubEnv("HANDY_MASTER_SECRET", "plugin-server-cost-test-key");
        await initEncrypt();
        initDbPostgres();
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        accountId = account.id;
        const machine = await db.machine.create({ data: {
            id: randomUUID(),
            accountId,
            metadata: "{}",
            installationId: INSTALLATION_ID,
            installationPublicKey: Uint8Array.from(keyPair.publicKey),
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
        try {
            if (!accountId) return;
            await db.pluginWebhookDelivery.deleteMany({ where: { accountId } });
            await db.pluginWebhookEndpoint.deleteMany({ where: { accountId } });
            await db.pluginWebhookRoute.updateMany({ where: { id: { in: routeIds } }, data: { currentCredentialId: null } });
            await db.pluginWebhookRoute.deleteMany({ where: { id: { in: routeIds } } });
            await db.pluginMachineMaterialization.deleteMany({ where: { accountId } });
            await db.accountPluginIntent.deleteMany({ where: { accountId } });
            await db.accountPluginUiArtifact.deleteMany({ where: { release: { accountId } } });
            await db.accountPluginRelease.deleteMany({ where: { accountId } });
            await db.artifact.deleteMany({ where: { accountId } });
            await db.accountChange.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId } });
            await db.account.delete({ where: { id: accountId } });
        } finally {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        }
    });

    async function createEndpoint(installationId = INSTALLATION_ID, pluginId = PLUGIN_ID) {
        const id = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({ data: {
            opaqueRouteId: id, verifierKind: "capabilityUrl_v1", routingKind: "accountEndpoint",
        } });
        routeIds.push(route.id);
        return await db.pluginWebhookEndpoint.create({ data: {
            id, routeId: route.id, accountId, pluginId, routingKind: "accountEndpoint",
            setupKind: "capabilityUrlV1", sourceInstanceId: id, webhookContributionId: "receive", handlerActionId: "handle",
            targetMachineId: machineId, targetMachineInstallationId: installationId,
            targetMaterializationId: "materialization", targetPluginVersion: VERSION,
        } });
    }

    it("reads the active signing credential without opening a transaction for one signed ingress", async () => {
        const endpoint = await createEndpoint();
        const secret = "synthetic-webhook-testing-secret";
        await db.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: {
            verifierKind: "github_hmac_sha256_v1", accountEndpointId: endpoint.id,
        } });
        await createInitialPluginWebhookCredentialV1({ routeId: endpoint.routeId, credentialVersionId: "initial", secret });
        const rawBody = Buffer.from("{}");
        const headers = {
            "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`,
            "x-github-delivery": "signed-ingress-cost",
            "x-github-event": "issues",
            "content-type": "application/json",
        };
        statements.length = 0;
        let admissionStart = 0;
        const result = await ingestPluginWebhookV1({
            opaqueRouteId: endpoint.id, rawBody, headers, now: NOW,
            reserveResolvedEndpoint: async () => {
                admissionStart = statements.length;
                return { release() {} };
            },
        });
        expect(result).toMatchObject({ kind: "accepted", duplicate: false });
        if (result.kind !== "accepted") throw new Error("Expected signed ingress admission");
        try {
            expect(admissionStart, "driver statements before the resolved endpoint reservation").toBe(3);
            expect(statements, "driver statements for the full signed ingress").toHaveLength(23);
            await expect(ingestPluginWebhookV1({
                opaqueRouteId: endpoint.id, rawBody, headers, now: NOW,
                reserveResolvedEndpoint: async () => {
                    await db.pluginWebhookRoute.update({
                        where: { id: endpoint.routeId }, data: { enabled: false, revokedAt: NOW },
                    });
                    return { release() {} };
                },
            })).resolves.toMatchObject({ kind: "rejected", statusCode: 404, code: "not_found" });
        } finally {
            await db.pluginWebhookDelivery.delete({ where: { id: result.deliveryId } });
        }
    });

    it("resolves a legacy exact webhook target with one Machine and materialization read each", async () => {
        const resolve = (owner: string) => inReadSnapshot(tx => resolveCurrentPluginWebhookTargetTxV1({
            tx, accountId: owner, serverIdentityId: SERVER_IDENTITY_ID,
            target: { machineId, materializationId: "materialization", pluginId: PLUGIN_ID },
        }));
        statements.length = 0;
        await expect(resolve(accountId)).resolves.toMatchObject({ machineInstallationId: INSTALLATION_ID, pluginVersion: VERSION });
        const machineReads = readsFrom("Machine").length;
        const materializationReads = readsFrom("PluginMachineMaterialization").length;
        await expect(resolve(randomUUID())).resolves.toBeNull();
        expect({ machineReads, materializationReads }).toEqual({ machineReads: 1, materializationReads: 1 });
    });

    it("uses the admitted exact installation for a signed permission request", async () => {
        const path = "/v1/plugins/permissions/grants/request";
        const app = Fastify();
        let requester = accountId;
        app.decorate("authenticate", async (request: { userId?: string }) => { request.userId = requester; });
        registerPluginPermissionGrantRoutes(app as unknown as Parameters<typeof registerPluginPermissionGrantRoutes>[0]);
        const body = {
            pluginId: PLUGIN_ID, capability: REVIEW_COMMENT_DIRECT_WRITE_SCOPE_V1,
            targetScope: { kind: "project", projectId: "project-1" },
            subject: GENERAL_PLUGIN_PERMISSION_SUBJECT_V1,
            reason: "Test exact signed permission admission",
            requester: { kind: "plugin", pluginId: PLUGIN_ID, sessionId: "session-1" },
            caller: { pluginId: PLUGIN_ID, machineId, materializationId: "materialization" },
        };
        const request = (payload = body) => app.inject({
            method: "POST", url: path, payload,
            headers: {
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    path, body: payload, keyPair, machineId, installationId: INSTALLATION_ID,
                }),
            },
        });
        try {
            statements.length = 0;
            const first = await request();
            const response = first.json<{ pendingRequest: { id: string; status: string } }>();
            expect(response, "signed request response").toMatchObject({ pendingRequest: { status: "pending" } });
            const createReads = readsFrom("Machine").length;
            statements.length = 0;
            const replay = await request();
            expect(replay.json()).toEqual(first.json());
            const replayReads = readsFrom("Machine").length;
            requester = randomUUID();
            expect((await request()).statusCode).toBe(403);
            requester = accountId;
            await db.machine.update({ where: { id: machineId }, data: { installationId: "replaced-installation" } });
            try {
                expect((await request()).statusCode).toBe(403);
            } finally {
                await db.machine.update({ where: { id: machineId }, data: { installationId: INSTALLATION_ID } });
            }
            expect({ createReads, replayReads }).toEqual({ createReads: 2, replayReads: 2 });

            const operations = createPluginPermissionGrantOperations();
            const grant = { accountId, userId: accountId, input: { requestId: response.pendingRequest.id } };
            statements.length = 0;
            await expect(operations.grant(grant)).resolves.toMatchObject({ pendingRequest: { status: "granted" } });
            expect(readsFrom("Machine")).toHaveLength(1);
            statements.length = 0;
            await expect(operations.grant(grant)).resolves.toMatchObject({ pendingRequest: { status: "granted" } });
            expect(readsFrom("Machine")).toHaveLength(0);

            const dismiss = await request({ ...body, targetScope: { ...body.targetScope, projectId: "project-2" } });
            const pending = dismiss.json<{ pendingRequest: { id: string } }>().pendingRequest;
            statements.length = 0;
            await expect(operations.dismissRequest({
                accountId, userId: accountId, input: { requestId: pending.id },
            })).resolves.toMatchObject({ pendingRequest: { status: "dismissed" } });
            expect(readsFrom("Machine")).toHaveLength(0);
        } finally {
            await app.close();
        }
    });

    it("opens a current browser frame without a second Account read or a read-only transaction", async () => {
        vi.stubEnv("HAPPIER_PLUGIN_UI_ARTIFACT_BROWSER_ORIGIN", "https://artifacts.happier.test");
        vi.stubEnv("HAPPIER_WEBAPP_URL", "https://app.happier.test");
        const operations = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({ enabled: true, maxArtifactBytes: 1024 * 1024, maxAccountBytes: 4 * 1024 * 1024 }),
        });
        const pluginId = "acme.browser-frame-cost";
        const release = { pluginId, version: VERSION };
        const files = [{ relativePath: "hosted-web/panel/index.html", bytes: new TextEncoder().encode("<p>test frame</p>") }];
        const graph = {
            artifactId: "panel", tier: "hostedWeb" as const, entry: files[0]!.relativePath,
            files: files.map(file => ({
                relativePath: file.relativePath, digest: computePluginUiArtifactSha256DigestV1(file.bytes), byteSize: file.bytes.byteLength,
            })),
            digest: computePluginUiArtifactFileSetSha256DigestV1(files),
            builtWith: { staging: "staticDirectory" as const }, hostUiApiRange: "^1.0.0",
        };
        const archive = createPluginUiArtifactArchiveV1({ pluginId, artifactGraph: graph, files });
        if (!archive) throw new Error("Expected hosted Web archive");
        const slot = {
            contributionId: "panel", artifactId: graph.artifactId, tier: graph.tier, platform: "web" as const,
            artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange,
        };
        await operations.publishRelease({ accountId, input: {
            sourceClass: "registryPackage",
            facts: {
                ref: release, archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                normalizedManifest: {
                    schemaVersion: 2, id: pluginId, version: VERSION, displayName: "Frame costs",
                    engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {},
                },
                collectionContracts: [], uiSlots: [slot],
                packageAssetArchive: { archiveDigestSha256: `sha256:${"c".repeat(64)}`, resources: [] },
            },
        } });
        await db.accountPluginIntent.create({ data: {
            accountId, pluginId, desiredVersion: VERSION, enabled: true, offlineUiHosting: "enabled", writableCollections: [],
        } });
        await operations.publishUiArtifact({ accountId, input: {
            release, slot, accountArtifactId: randomUUID(),
            artifact: {
                header: encodePlainArtifactStoredContent(archive.header),
                body: encodePlainArtifactStoredContent({ body: encodePluginUiArtifactArchiveBodyV1(archive.body) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            },
        } });
        const input = {
            release, contributionId: slot.contributionId, artifactId: slot.artifactId, tier: slot.tier,
            platform: slot.platform, expectedArtifactDigest: slot.artifactDigest,
        };
        statements.length = 0;
        const issued = await operations.issueBrowserArtifactFrame({ accountId, input });
        const issueCount = statements.length;
        const capability = new URL(issued.url).pathname.split("/").filter(Boolean).at(-1);
        if (!capability) throw new Error("Expected frame capability");
        const serve = () => operations.readBrowserArtifactFrame({
            capability, requestPath: "index.html", request: { protocol: "https", host: "artifacts.happier.test" },
        });
        statements.length = 0;
        const served = await serve();
        expect(new TextDecoder().decode(served.bytes)).toBe("<p>test frame</p>");
        const serveCount = statements.length;
        const intentWhere = { accountId_pluginId: { accountId, pluginId } };
        await db.accountPluginIntent.update({ where: intentWhere, data: { offlineUiHosting: "disabled" } });
        await expect(serve()).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_not_opted_in" });
        await expect(operations.issueBrowserArtifactFrame({ accountId, input })).rejects.toMatchObject({
            code: "plugin_ui_artifact_hosting_not_opted_in",
        });
        await db.accountPluginIntent.update({ where: intentWhere, data: { offlineUiHosting: "enabled" } });
        await expect(operations.issueBrowserArtifactFrame({
            accountId, input: { ...input, expectedArtifactDigest: `sha256:${"f".repeat(64)}` },
        })).rejects.toMatchObject({ code: "plugin_release_content_conflict" });
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: "e2ee" } });
        try {
            await expect(serve()).rejects.toMatchObject({ code: "plugin_ui_artifact_browser_e2ee_unavailable" });
            await expect(operations.issueBrowserArtifactFrame({ accountId, input })).rejects.toMatchObject({
                code: "plugin_ui_artifact_browser_e2ee_unavailable",
            });
        } finally {
            await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
        }
        // Cold issue: 1 metadata-only snapshot JOIN + 1 Artifact BLOB fetch. Warm serve: 1 metadata-only snapshot JOIN.
        expect({ issueCount, serveCount }).toEqual({ issueCount: 2, serveCount: 1 });
    });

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

    it("compacts expired terminal metadata without a second quota census and preserves the exact terminal limit", async () => {
        const endpoint = await createEndpoint();
        const stored = createStoredDeliveryFixture(NOW);
        const admit = () => admitPluginWebhookDeliveryV1({
            endpointId: endpoint.id, routeId: endpoint.routeId, expectedEndpointRevision: endpoint.revision,
            verifierKind: "capabilityUrl_v1", deliveryIdentityDigest: randomBytes(32).toString("hex"), stored, now: NOW,
        });
        const first = await admit();
        if (first.kind !== "admitted") throw new Error("Expected durable admission");
        try {
            // Match the policy's real terminal-history ceiling, retaining all
            // but one row beyond this admission's retention boundary.
            await db.$executeRaw`
                INSERT INTO "PluginWebhookDelivery"
                SELECT terminal.*
                FROM "PluginWebhookDelivery" AS delivery
                CROSS JOIN generate_series(1, ${PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1}::integer) AS ordinal
                CROSS JOIN LATERAL jsonb_populate_record(NULL::"PluginWebhookDelivery",
                    to_jsonb(delivery) || jsonb_build_object(
                        'id', delivery.id || '_terminal_' || ordinal,
                        'deliveryIdentityDigest', md5(delivery."deliveryIdentityDigest" || ordinal) || md5(ordinal::text),
                        'state', 'succeeded', 'payloadBytes', 0, 'payload', NULL,
                        'metadataDeleteAt', CASE WHEN ordinal = 1 THEN ${NOW} ELSE ${new Date(NOW.getTime() + 60_000)} END
                    )) AS terminal
                WHERE delivery.id = ${first.deliveryId}
            `;
            statements.length = 0;
            await expect(admit()).resolves.toMatchObject({ kind: "admitted" });
            const quotaCensuses = statements.filter(sql => sql.includes('"PluginWebhookDelivery"') && /\b(?:COUNT|SUM)\s*\(/i.test(sql));
            expect(quotaCensuses, "one quota census even when retention deletes terminal rows").toHaveLength(1);
            const captured = quotaStatement.current;
            if (!captured) throw new Error("Expected the quota census statement");
            interface QueryPlan {
                "Node Type": string;
                "Actual Rows": number;
                "Index Name"?: string;
                Output?: string[];
                Plans?: QueryPlan[];
            }
            const parameters: unknown[] = JSON.parse(captured.params);
            const explained = await db.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: QueryPlan }> }>>(
                `EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${captured.query}`, ...parameters,
            );
            const nodes: QueryPlan[] = [];
            const visit = (node: QueryPlan) => {
                nodes.push(node);
                node.Plans?.forEach(visit);
            };
            visit(explained[0]!["QUERY PLAN"][0]!.Plan);
            const payloadAggregates = nodes.filter(node => node["Node Type"] === "Aggregate"
                && node.Output?.some(output => /\bsum\(/i.test(output)));
            const payloadAggregateRows = payloadAggregates.map(node => node.Plans![0]!["Actual Rows"]);
            expect(payloadAggregateRows, "terminal history never enters either payload SUM").toEqual([2, 2]);
            console.info("WEBHOOK_QUOTA_PLAN", JSON.stringify({
                payloadAggregateRows,
                indexes: nodes.flatMap(node => node["Index Name"] ? [node["Index Name"]] : []),
            }));
            expect(await db.pluginWebhookDelivery.count({ where: {
                endpointId: endpoint.id, state: "succeeded", payloadBytes: 0n,
            } })).toBe(PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1 - 1);

            // The one remaining slot is real; once filled with unexpired
            // metadata, ingress still refuses custody at the exact limit.
            await db.pluginWebhookDelivery.update({ where: { id: first.deliveryId }, data: {
                state: "succeeded", payloadBytes: 0n, payload: prismaRuntime.DbNull,
                metadataDeleteAt: new Date(NOW.getTime() + 60_000),
            } });
            await expect(admit()).resolves.toEqual({ kind: "quotaExceeded" });
        } finally {
            await db.pluginWebhookDelivery.deleteMany({ where: { endpointId: endpoint.id } });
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
        await expect(authenticate(INSTALLATION_ID)).resolves.toMatchObject({ pluginId: PLUGIN_ID });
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

    it("keeps the Account status maintenance statement budget constant across different retry times", async () => {
        const endpoint = await createEndpoint();
        const earlier = new Date(NOW.getTime() - 1_000);
        const later = new Date(NOW.getTime() + 60_000);
        const stored = createStoredDeliveryFixture(earlier);
        const readWithDueRows = async (rowsPerTransition: number, lease: "unstarted" | "retrying" | "exhausted" = "unstarted") => {
            await db.pluginWebhookDelivery.createMany({ data: Array.from({ length: 2 * rowsPerTransition }, (_, index) => {
                const claimed = index < rowsPerTransition;
                return {
                    endpointId: endpoint.id, accountId, routeId: endpoint.routeId,
                    deliveryIdentityDigest: randomBytes(32).toString("hex"), verifierKind: "capabilityUrl_v1",
                    targetMachineId: machineId, targetMachineInstallationId: INSTALLATION_ID,
                    targetMaterializationId: "materialization", targetPluginId: PLUGIN_ID, targetPluginVersion: VERSION,
                    endpointRevision: endpoint.revision, endpointWebhookContributionId: "receive",
                    endpointHandlerActionId: "handle", endpointSourceInstanceId: endpoint.id,
                    payloadKind: "plain", payload: stored.envelope, payloadBytes: BigInt(stored.payloadBytes),
                    wireVersion: 1, payloadVersion: 1,
                    state: claimed ? "claimed" : "queued",
                    ...(claimed ? {
                        leaseId: randomUUID(), claimedByMachineId: machineId,
                        claimedByMachineInstallationId: INSTALLATION_ID, firstClaimAt: earlier,
                        leaseExpiresAt: earlier,
                        ...(lease === "unstarted" ? {} : { executionStartedAt: earlier,
                            attemptCount: lease === "exhausted" ? PLUGIN_WEBHOOK_MAX_ATTEMPTS_V1 : 1 + (index % 6) * 2 }),
                    } : {}),
                    nextAttemptAt: later,
                    metadataDeleteAt: claimed ? later : earlier, receivedAt: earlier,
                };
            }) });
            try {
                statements.length = 0;
                const result = await readPluginWebhookAccountStatusV1({
                    accountId, input: { pageSize: 100, deadLetterPageSize: 0 }, now: NOW,
                });
                const cost = statements.filter(sql => /^\s*(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(sql)).length;
                const recoveryUpdates = statements.filter(sql => /^\s*UPDATE\b/i.test(sql)
                    && /\bUPDATE\s+"(?:public"\.)?"?PluginWebhookDelivery"/i.test(sql)
                    && sql.slice(sql.indexOf("WHERE")).includes('"leaseExpiresAt"'));
                expect.soft(statements.filter(sql => /^SET TRANSACTION READ ONLY\b/i.test(sql))).toHaveLength(1);
                expect(result.endpoints.find(row => row.webhookEndpointId === endpoint.id)?.queue).toMatchObject({
                    queued: lease === "unstarted" ? rowsPerTransition : 0,
                    retrying: lease === "retrying" ? rowsPerTransition : 0,
                    claimed: 0,
                    deadLetter: lease === "exhausted" ? 2 * rowsPerTransition : rowsPerTransition,
                });
                if (lease === "retrying") {
                    const rows = await db.pluginWebhookDelivery.findMany({ where: { endpointId: endpoint.id, state: "queued" },
                        select: { attemptCount: true, nextAttemptAt: true, leaseId: true, lastErrorCode: true } });
                    expect(rows).toHaveLength(rowsPerTransition);
                    for (const row of rows) {
                        const delayMs = row.nextAttemptAt.getTime() - NOW.getTime();
                        expect(row).toMatchObject({ leaseId: null, lastErrorCode: "lease_expired" });
                        expect(delayMs).toBeGreaterThanOrEqual(resolvePluginWebhookRetryDelayMsV1({ attempt: row.attemptCount, random: () => 0 }));
                        expect(delayMs).toBeLessThanOrEqual(resolvePluginWebhookRetryDelayMsV1({ attempt: row.attemptCount, random: () => 1 - Number.EPSILON }));
                    }
                }
                return { cost, recoveryUpdates: recoveryUpdates.length };
            } finally {
                await db.pluginWebhookDelivery.deleteMany({ where: { endpointId: endpoint.id } });
            }
        };
        const twoRows = await readWithDueRows(1);
        const twentyFourRows = await readWithDueRows(12);
        const twentyFourJitteredRows = await readWithDueRows(12, "retrying");
        const twentyFourExhaustedRows = await readWithDueRows(12, "exhausted");
        expect(twoRows.recoveryUpdates).toBe(1);
        expect(twentyFourRows.recoveryUpdates).toBe(twoRows.recoveryUpdates);
        expect(twentyFourJitteredRows, "data statements for 12 independently jittered retries and 12 terminal transitions").toEqual(twentyFourRows);
        expect(twentyFourExhaustedRows.recoveryUpdates).toBe(1);
    });

    it("deletes the ordered retention batch in one set while publishing each affected plugin", async () => {
        const earlier = new Date(NOW.getTime() - 1_000);
        const later = new Date(NOW.getTime() + 1_000);
        const stored = createStoredDeliveryFixture(earlier);
        const runForPlugins = async (pluginIds: string[]) => {
            const endpoints = await Promise.all(pluginIds.map(pluginId => createEndpoint(INSTALLATION_ID, pluginId)));
            const rows = endpoints.map((endpoint, index) => ({
                id: `retention-${String(index).padStart(2, "0")}-a`,
                endpointId: endpoint.id, accountId, routeId: endpoint.routeId,
                deliveryIdentityDigest: randomBytes(32).toString("hex"), verifierKind: "capabilityUrl_v1",
                targetMachineId: machineId, targetMachineInstallationId: INSTALLATION_ID,
                targetMaterializationId: "materialization", targetPluginId: pluginIds[index], targetPluginVersion: VERSION,
                endpointRevision: endpoint.revision, endpointWebhookContributionId: "receive",
                endpointHandlerActionId: "handle", endpointSourceInstanceId: endpoint.id,
                payloadKind: "plain", payloadBytes: 0n, wireVersion: 1, payloadVersion: 1,
                state: "dead_letter", nextAttemptAt: NOW, metadataDeleteAt: earlier, receivedAt: earlier,
            }));
            const remaining = [
                { ...rows[0], id: "retention-zz-tie" },
                { ...rows[0], id: "retention-00-newer", metadataDeleteAt: NOW },
                { ...rows[0], id: "retention-00-future", metadataDeleteAt: later },
                { ...rows[0], id: "retention-00-payload", payload: stored.envelope, payloadBytes: BigInt(stored.payloadBytes), payloadPurgeAt: earlier },
            ].map(row => ({ ...row, deliveryIdentityDigest: randomBytes(32).toString("hex") }));
            const cursor = (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } })).seq;
            await db.pluginWebhookDelivery.createMany({ data: [...rows, ...remaining] });
            try {
                statements.length = 0;
                await expect(purgeExpiredPluginWebhookDeliveriesV1({ now: NOW, batchSize: pluginIds.length })).resolves.toEqual({
                    payloadsPurged: 1, metadataDeleted: pluginIds.length, tombstonesDeleted: 0,
                });
                const deletes = statements.filter(sql => /^\s*DELETE\s+FROM\s+.*"PluginWebhookDelivery"/i.test(sql)).length;
                expect.soft(statements.filter(sql => /^SET TRANSACTION READ ONLY\b/i.test(sql))).toHaveLength(1);
                const deliveries = await db.pluginWebhookDelivery.findMany({
                    where: { endpointId: { in: endpoints.map(endpoint => endpoint.id) } },
                    select: { id: true, payloadBytes: true },
                    orderBy: { id: "asc" },
                });
                expect(deliveries).toEqual(remaining.map(({ id }) => ({ id, payloadBytes: 0n })).sort((a, b) => a.id.localeCompare(b.id)));
                const changes = await db.accountChange.findMany({
                    where: { accountId, kind: "pluginDomain", cursor: { gt: cursor } },
                    orderBy: { cursor: "asc" },
                    select: { hint: true },
                });
                expect(changes).toEqual([...pluginIds].sort((a, b) => a.localeCompare(b)).map(pluginId => ({
                    hint: { pluginDomain: "webhook", pluginId },
                })));
                return deletes;
            } finally {
                await db.pluginWebhookDelivery.deleteMany({ where: { endpointId: { in: endpoints.map(endpoint => endpoint.id) } } });
            }
        };
        const singlePlugin = await runForPlugins(["acme.retention-one"]);
        const sixPlugins = await runForPlugins(["acme.retention-f", "acme.retention-a", "acme.retention-e", "acme.retention-d", "acme.retention-c", "acme.retention-b"]);
        expect(singlePlugin, "delivery DELETE statements for one plugin").toBe(1);
        expect(sixPlugins, "delivery DELETE statements for six plugins in one Account").toBe(singlePlugin);
    });
});
