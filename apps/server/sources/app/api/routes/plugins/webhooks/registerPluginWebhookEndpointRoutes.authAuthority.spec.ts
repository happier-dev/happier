import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { API_TOKEN_FULL_GRANT_V1, PluginWebhookActionHttpPathsV1 } from "@happier-dev/protocol";
import {
    PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1, PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1,
} from "@happier-dev/protocol/plugins/webhooks/statusV1";
import { PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 } from "@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1";
import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";

import type { Fastify as AppFastify } from "@/app/api/types";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { decryptPluginWebhookCredentialSecretV1 } from "@/app/plugins/webhooks/credentialCipher";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { registerRemoteMcpRoutes } from "../../mcp/registerRemoteMcpRoutes";
import { remoteMcpTestRequest } from "../../mcp/remoteMcpTestWire";
import { enableAuthentication } from "../../../utils/enableAuthentication";
import { enableSchemaValidation } from "../../../utils/enableSchemaValidation";
import { registerPluginWebhookEndpointRoutes } from "./registerPluginWebhookEndpointRoutes";

const ACCOUNT_ID = "webhook-route-account";
const TERMINAL_ENDPOINT = "wh_ep_AAECAwQFBgcICQoLDA0ODw";
const ACCOUNT_ENDPOINT = "wh_ep_EAECAwQFBgcICQoLDA0ODw";

describe("plugin webhook HTTP credential admission", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-webhook-route-auth-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_PUBLIC_SERVER_URL: "https://happier.example" } });
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
    }, 120_000);
    afterAll(async () => await harness.close());

    async function seedEndpoint(endpointId: string) {
        const route = await db.pluginWebhookRoute.create({ data: { opaqueRouteId: `opaque-${endpointId}`,
            verifierKind: "github_hmac_sha256_v1", routingKind: "accountEndpoint" } });
        await db.pluginWebhookEndpoint.create({ data: { id: endpointId, accountId: ACCOUNT_ID, pluginId: "acme.github",
            webhookContributionId: "github-events", handlerActionId: "handle-webhook", sourceInstanceId: endpointId,
            setupKind: "accountEndpointV1", routeId: route.id, routingKind: "accountEndpoint", targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1", targetMaterializationId: "materialization-1", targetPluginVersion: "1.0.0" } });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpointId } });
        return route.id;
    }

    it("reports a queued retry cause and keeps full endpoint status restricted to the present user", async () => {
        const endpointId = "wh_ep_IAECAwQFBgcICQoLDA0ODw";
        const routeId = await seedEndpoint(endpointId);
        const now = new Date();
        const retryCode = "gitlab.version-unavailable";
        const delivery = await db.pluginWebhookDelivery.create({ data: {
            endpointId, accountId: ACCOUNT_ID, routeId,
            deliveryIdentityDigest: "a".repeat(64), verifierKind: "github_hmac_sha256_v1",
            targetMachineId: "machine-1", targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1", targetPluginId: "acme.github", targetPluginVersion: "1.0.0",
            endpointRevision: 1, endpointWebhookContributionId: "github-events", endpointHandlerActionId: "handle-webhook",
            endpointSourceInstanceId: endpointId, payloadKind: "plain", payload: { t: "plain", v: {} }, payloadBytes: 64n,
            wireVersion: 1, payloadVersion: 1, state: "queued", attemptCount: 2, nextAttemptAt: now,
            lastErrorCode: retryCode, receivedAt: now, metadataDeleteAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
        } });
        const app = Fastify({ logger: false });
        enableSchemaValidation(app);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(typed);
        registerRemoteMcpRoutes(typed);
        registerPluginWebhookEndpointRoutes(typed, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        try {
            const token = await auth.createToken(ACCOUNT_ID, undefined, {
                signIn: { none: "readiness" }, kind: "account", authority: "present_user",
            });
            const request = { method: "POST" as const, payload: { pageSize: 50, deadLetterPageSize: 0 } };
            const headers = { authorization: `Bearer ${token}` };
            const full = await app.inject({ ...request, url: PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, headers });
            expect(full.statusCode, full.statusCode === 200 ? undefined : full.json().message).toBe(200);
            expect(full.json().endpoints).toContainEqual(expect.objectContaining({
                webhookEndpointId: endpointId,
                publicUrl: expect.stringContaining("https://happier.example/"),
                queue: expect.objectContaining({ retrying: 1, retryErrorCode: retryCode }),
            }));

            const delegated = { ...headers, [AUTHORITY_CEILING_HEADER_V1]: "account_automation" };
            const refused = await app.inject({ ...request, url: PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, headers: delegated });
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: "present_user_required" });

            for (const admitted of [headers, delegated]) {
                const safe = await app.inject({ ...request, url: PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1, headers: admitted });
                expect(safe.statusCode).toBe(200);
                expect(safe.json().endpoints).toContainEqual(expect.objectContaining({
                    webhookEndpointId: endpointId,
                    queue: expect.objectContaining({ retrying: 1, retryErrorCode: retryCode }),
                }));
                expect(safe.json().endpoints.every((endpoint: object) => !("publicUrl" in endpoint))).toBe(true);
            }
            const unauthenticated = await app.inject({ ...request, url: PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1 });
            expect(unauthenticated.statusCode).toBe(401);

            const pat = await auth.createApiToken({
                accountId: ACCOUNT_ID, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(ACCOUNT_ID, "Webhook status"),
            });
            const unrelatedPat = await auth.createApiToken({
                accountId: ACCOUNT_ID, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(ACCOUNT_ID, "Unrelated Action"),
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["projects.list"] }, targets: null },
            });
            const scopedPat = await auth.createApiToken({
                accountId: ACCOUNT_ID, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(ACCOUNT_ID, "Scoped Webhook status"),
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1] }, targets: null },
            });
            const readStatus = (bearer: string) => app.inject({
                ...request, url: PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${bearer}` },
            });
            const scopedStatus = await readStatus(scopedPat.token);
            expect(scopedStatus.statusCode).toBe(200);
            expect(scopedStatus.json().endpoints).toContainEqual(expect.objectContaining({ webhookEndpointId: endpointId }));
            expect(scopedStatus.json().endpoints.every((endpoint: object) => !("publicUrl" in endpoint))).toBe(true);
            const unrelatedStatus = await readStatus(unrelatedPat.token);
            expect(unrelatedStatus.statusCode).toBe(403);
            expect(unrelatedStatus.json()).toEqual({ error: "credential_scope_denied" });
            const callStatus = (bearer: string) => app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${bearer}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: "plugin_webhook_status_read", arguments: request.payload } },
            }));
            const mcpSuccess = (await callStatus(pat.token)).json();
            expect(mcpSuccess).toHaveProperty("result.content");
            expect(JSON.parse(mcpSuccess.result.content[0].text)).toEqual((await app.inject({
                ...request, url: PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1, headers: delegated,
            })).json());

            await db.pluginWebhookDelivery.update({ where: { id: delivery.id }, data: { state: "dead_letter", deadLetteredAt: now } });
            const afterRetry = await readStatus(scopedPat.token);
            expect(afterRetry.statusCode).toBe(200);
            expect(afterRetry.json().endpoints).toContainEqual(expect.objectContaining({
                webhookEndpointId: endpointId,
                queue: expect.objectContaining({ retrying: 0, deadLetter: 1 }),
            }));
            expect(afterRetry.json().endpoints[0].queue).not.toHaveProperty("retryErrorCode");

            const mcpRefusal = (await callStatus(unrelatedPat.token)).json();
            expect(mcpRefusal.result.isError).toBe(true);
            expect(JSON.parse(mcpRefusal.result.content[0].text)).toMatchObject({ errorCode: "credential_scope_denied" });
        } finally { await app.close(); }
    });

    it("refuses Directory mutation and secret disclosure and configures real credentials for Account and terminal callers", async () => {
        const terminalRouteId = await seedEndpoint(TERMINAL_ENDPOINT);
        const accountRouteId = await seedEndpoint(ACCOUNT_ENDPOINT);
        const app = Fastify({ logger: false });
        enableSchemaValidation(app);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(typed);
        registerPluginWebhookEndpointRoutes(typed, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        const url = PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.credential.configure"];
        try {
            const directory = await auth.createToken(ACCOUNT_ID, undefined, { signIn: { none: "readiness" }, kind: "account_directory", authority: "present_user" });
            const refused = await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${directory}` },
                payload: { webhookEndpointId: TERMINAL_ENDPOINT, expectedRevision: 1 } });
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: "present_user_required" });
            expect(refused.json()).not.toHaveProperty("oneTimeGeneratedSecret");
            expect(await db.pluginWebhookCredential.count()).toBe(0);
            expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: TERMINAL_ENDPOINT } })).toMatchObject({ revision: 1 });

            for (const [kind, endpointId, routeId] of [
                ["terminal", TERMINAL_ENDPOINT, terminalRouteId], ["account", ACCOUNT_ENDPOINT, accountRouteId],
            ] as const) {
                const token = await auth.createToken(ACCOUNT_ID, undefined, { signIn: { none: "readiness" }, kind, authority: kind === "terminal" ? "account_automation" : "present_user" });
                const response = await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}`,
                    ...(kind === "terminal" ? { [AUTHORITY_CEILING_HEADER_V1]: "account_automation" } : {}) },
                    payload: { webhookEndpointId: endpointId, expectedRevision: 1 } });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ kind: "configured", webhookEndpointId: endpointId, revision: 2,
                    oneTimeGeneratedSecret: expect.any(String) });
                const credential = await db.pluginWebhookCredential.findFirstOrThrow({ where: { routeId } });
                expect(decryptPluginWebhookCredentialSecretV1({ routeId, verifierKind: "github_hmac_sha256_v1",
                    credentialVersionId: credential.credentialVersionId, encryptedSecret: new Uint8Array(credential.encryptedSecret) }))
                    .toBe(response.json().oneTimeGeneratedSecret);
                expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } })).toMatchObject({ revision: 2 });
            }
            expect(await db.pluginWebhookCredential.count()).toBe(2);
        } finally { await app.close(); }
    });
});
