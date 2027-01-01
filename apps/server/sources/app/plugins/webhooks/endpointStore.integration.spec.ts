import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
    normalizePluginReleaseFactsV1,
    PluginWebhookEndpointCredentialConfigureInputV1Schema,
    PluginWebhookEndpointConvergeTargetInputV1Schema,
    PluginWebhookEndpointEnsureInputV1Schema,
    PluginWebhookEndpointRetargetInputV1Schema,
    type PluginWebhookEndpointEnsureInputV1,
} from "@happier-dev/protocol";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqliteTransactionModes } from "@/testkit/observeSqliteRequests";

import {
    PluginWebhookEndpointStoreError,
    ensurePluginWebhookEndpointV1,
    managedSep3415EndpointKey,
    readPluginWebhookEndpointV1,
    retargetPluginWebhookEndpointV1,
    revokePluginWebhookEndpointV1,
} from "./endpointStore";
import {
    configurePluginWebhookEndpointCredentialV1,
    finishPluginWebhookEndpointCredentialRotationV1,
    rotatePluginWebhookEndpointCredentialV1,
} from "./endpointActions";
import { createPluginWebhookEndpointActionsV1 } from "./endpointActions";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import { ingestPluginWebhookV1, preparePluginWebhookSignatureVerifierV1 } from "./ingest";
import { createHmac } from "node:crypto";
import { readPluginWebhookAccountStatusV1 } from "./statusStore";
import { readProviderInstallationBindingIdV1 } from "./routingKind";
import { authorizeSharedInstallationV1, issueSharedInstallationAuthorizationV1 } from "./sharedInstallationAuthorization";

const ACCOUNT_ID = "account-webhook-endpoint";
const TARGET = {
    materialization: {
        machineId: "machine-1",
        materializationId: "materialization-1",
        pluginId: "acme.github",
    },
    machineInstallationId: "machine-installation-1",
    pluginVersion: "1.0.0",
} as const;
const CONTRIBUTION = {
    pluginId: "acme.github",
    localId: "github-events",
    handlerActionLocalId: "handle-webhook",
    verifierKind: "github_hmac_sha256_v1" as const,
    routingKind: "accountEndpoint" as const,
};

const SHARED_CONTRIBUTION = {
    ...CONTRIBUTION,
    routingKind: "providerInstallation" as const,
};

function deterministicRandomBytes() {
    let seed = 0;
    return (length: number) => Uint8Array.from({ length }, (_, index) => (seed++ + index) & 0xff);
}

function ensureInput(overrides: Partial<PluginWebhookEndpointEnsureInputV1> = {}) {
    return PluginWebhookEndpointEnsureInputV1Schema.parse({
        webhookContribution: { pluginId: "acme.github", localId: "github-events" },
        targetMaterialization: TARGET.materialization,
        sourceInstanceId: "source-primary",
        setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
        idempotencyKey: "ensure-endpoint-primary-0001",
        ...overrides,
    });
}

async function seedSharedInstallationRoute() {
    const route = await db.pluginWebhookRoute.create({
        data: {
            opaqueRouteId: "wh_route_shared_installation",
            verifierKind: "github_hmac_sha256_v1",
            routingKind: "providerInstallation",
            operatorPluginId: SHARED_CONTRIBUTION.pluginId,
            operatorWebhookContributionId: SHARED_CONTRIBUTION.localId,
        },
    });
    const credential = await db.pluginWebhookCredential.create({
        data: {
            routeId: route.id,
            credentialVersionId: "wh_cred_shared_installation",
            verifierKind: "github_hmac_sha256_v1",
            encryptedSecret: Buffer.from("shared-installation-secret", "utf8"),
            state: "current",
        },
    });
    return await db.pluginWebhookRoute.update({
        where: { id: route.id },
        data: { currentCredentialId: credential.id },
    });
}

function authorizeFixtureInstallation(routeId: string, providerInstallationId = "123"): Promise<string> {
    return issueSharedInstallationAuthorizationV1({ accountId: ACCOUNT_ID, routeId, providerInstallationId }, new Date(Date.now() + 60_000));
}

describe("plugin webhook endpoint lifecycle store", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-webhook-endpoint-store-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HANDY_MASTER_SECRET: "webhook-endpoint-store-master-secret",
                HAPPIER_SERVER_IDENTITY_ID: "srv_endpointStoreCurrent1",
                HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
            },
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.repeatKey.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.pluginWebhookEndpointOperation.deleteMany(),
            () => db.pluginWebhookCredential.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedAccount() {
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
    }

    it("keeps the managed SEP-3415 route namespace under Automation Save", async () => {
        await seedAccount();
        await expect(ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, contribution: CONTRIBUTION, target: TARGET, publicBaseUrl: "https://happier.example",
            input: ensureInput({ idempotencyKey: managedSep3415EndpointKey("trigger-issued-by-client", 0) }),
        })).rejects.toMatchObject({ code: "endpoint_unavailable" });
        expect(await db.pluginWebhookEndpoint.count()).toBe(0);
    });

    async function readWebhookChange() {
        return await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: ACCOUNT_ID,
                    kind: "pluginDomain",
                    entityId: "pluginDomain/acme.github/webhook",
                },
            },
            select: { cursor: true, hint: true },
        });
    }

    it("commits route, endpoint, credential, and ensure idempotency atomically without redisclosing a lost secret", async () => {
        await seedAccount();
        const input = ensureInput();
        const params = {
            accountId: ACCOUNT_ID,
            input,
            contribution: CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            randomBytes: deterministicRandomBytes(),
        } as const;

        const created = await ensurePluginWebhookEndpointV1(params);
        expect(created).toMatchObject({
            revision: 1,
            publicUrl: expect.stringMatching(/^https:\/\/happier\.example\/v1\/plugins\/webhooks\/[A-Za-z0-9_-]+$/u),
            readiness: "providerConfirmationRequired",
            oneTimeGeneratedSecret: expect.any(String),
        });
        expect(await db.pluginWebhookEndpoint.count()).toBe(1);
        expect(await db.pluginWebhookRoute.count()).toBe(1);
        expect(await db.pluginWebhookCredential.count()).toBe(1);
        const createdChange = await readWebhookChange();
        expect(createdChange).toEqual({
            cursor: expect.any(Number),
            hint: { pluginDomain: "webhook", pluginId: "acme.github" },
        });

        await expect(ensurePluginWebhookEndpointV1(params)).resolves.toEqual({
            webhookEndpointId: created.webhookEndpointId,
            revision: 1,
            publicUrl: created.publicUrl,
            readiness: "credentialDisclosureLost",
        });
        await expect(readWebhookChange()).resolves.toEqual(createdChange);

        await expect(ensurePluginWebhookEndpointV1({
            ...params,
            input: ensureInput({ sourceInstanceId: "source-changed" }),
        })).rejects.toMatchObject({ code: "idempotency_conflict" } satisfies Partial<PluginWebhookEndpointStoreError>);
    });

    it("classifies an existing source binding before generating endpoint identities", async () => {
        await seedAccount();
        await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput(),
            contribution: CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            randomBytes: deterministicRandomBytes(),
        });
        const randomBytes = vi.fn(deterministicRandomBytes());

        await expect(ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput({ idempotencyKey: "ensure-endpoint-source-conflict-0002" }),
            contribution: CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            randomBytes,
        })).rejects.toMatchObject({ code: "source_conflict" } satisfies Partial<PluginWebhookEndpointStoreError>);

        expect(randomBytes).not.toHaveBeenCalled();
        await expect(db.pluginWebhookEndpoint.count()).resolves.toBe(1);
    });

    it("classifies an authorized duplicate shared installation before generating endpoint identities", async () => {
        await seedAccount();
        const route = await seedSharedInstallationRoute();
        const installationSetup = {
            kind: "githubSharedInstallationV1", installationId: "123",
            installationAuthorizationRef: await authorizeFixtureInstallation(route.id),
        } as const;
        const first = ensureInput({
            sourceInstanceId: "source-shared-installation-1",
            setup: installationSetup,
            idempotencyKey: "ensure-shared-installation-0001",
        });
        await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: first,
            contribution: SHARED_CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            authorizeSharedInstallation: authorizeSharedInstallationV1,
            randomBytes: deterministicRandomBytes(),
        });
        const randomBytes = vi.fn(deterministicRandomBytes());

        await expect(ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput({
                sourceInstanceId: "source-shared-installation-2",
                setup: { ...installationSetup, installationAuthorizationRef: await authorizeFixtureInstallation(route.id) },
                idempotencyKey: "ensure-shared-installation-0002",
            }),
            contribution: SHARED_CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            authorizeSharedInstallation: authorizeSharedInstallationV1,
            randomBytes,
        })).rejects.toMatchObject({ code: "installation_conflict" } satisfies Partial<PluginWebhookEndpointStoreError>);

        expect(randomBytes).not.toHaveBeenCalled();
        await expect(db.pluginWebhookEndpoint.count()).resolves.toBe(1);
    });

    it("moves a connection's endpoint to its newly approved installation", async () => {
        await seedAccount();
        const route = await seedSharedInstallationRoute();
        const approve = async (installationId: string, installationAuthorizationRef: string, idempotencyKey: string) => await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, contribution: SHARED_CONTRIBUTION, target: TARGET, publicBaseUrl: "https://happier.example",
            authorizeSharedInstallation: authorizeSharedInstallationV1,
            input: ensureInput({ setup: { kind: "githubSharedInstallationV1", installationId, installationAuthorizationRef }, idempotencyKey }),
        });
        const first = await approve("123", await authorizeFixtureInstallation(route.id), "ensure-approved-installation-0001");

        await expect(approve("456", "unproved-installation", "ensure-approved-installation-0002")).rejects.toMatchObject({ code: "installation_conflict" });
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: first.webhookEndpointId } }))
            .resolves.toMatchObject({ enabled: true, providerInstallationId: "123" });

        const second = await approve("456", await authorizeFixtureInstallation(route.id, "456"), "ensure-approved-installation-0002");
        expect(second.webhookEndpointId).not.toBe(first.webhookEndpointId);
        await expect(db.pluginWebhookEndpoint.findMany({ where: { sourceInstanceId: "source-primary" },
            select: { id: true, providerInstallationId: true, enabled: true } }))
            .resolves.toEqual([{ id: second.webhookEndpointId, providerInstallationId: "456", enabled: true }]);
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: first.webhookEndpointId } }))
            .resolves.toMatchObject({ enabled: false, providerInstallationId: null, releasedAt: expect.any(Date) });
        // The same place approved once more, without the provider ever reporting a removal.
        await expect(approve("456", await authorizeFixtureInstallation(route.id, "456"), "ensure-approved-installation-0003"))
            .resolves.toMatchObject({ readiness: expect.any(String) });
    });

    it.each([
        ["Slack", "slack_events_hmac_v1", { kind: "slackSharedInstallationV1", teamId: "T1", appId: "A1" }],
        ["Discord", "discord_gateway_v1", { kind: "discordSharedInstallationV1", applicationId: "1",
            scope: { kind: "directMessage", userId: "2" } }],
    ] as const)("lets a person approve %s again after an attempt they left halfway, and nobody else", async (_name, verifierKind, binding) => {
        await seedAccount();
        const otherAccountId = "account-webhook-endpoint-other";
        await db.account.create({ data: { id: otherAccountId, publicKey: null, encryptionMode: "plain" } });
        const contribution = { ...SHARED_CONTRIBUTION, verifierKind };
        const route = await seedSharedInstallationRoute();
        await db.pluginWebhookRoute.update({ where: { id: route.id },
            data: { verifierKind, ...(binding.kind === "discordSharedInstallationV1" ? { currentCredentialId: null } : {}) } });
        const providerInstallationId = readProviderInstallationBindingIdV1(binding)!;
        const approve = async (accountId: string, attempt: string, proof?: string) => await ensurePluginWebhookEndpointV1({
            accountId, contribution, target: TARGET, publicBaseUrl: "https://happier.example",
            authorizeSharedInstallation: authorizeSharedInstallationV1,
            input: ensureInput({ sourceInstanceId: `source-${attempt}`, idempotencyKey: `ensure-left-halfway-${attempt}`,
                setup: { ...binding, installationAuthorizationRef: proof ?? await issueSharedInstallationAuthorizationV1(
                    { accountId, routeId: route.id, providerInstallationId, installerUserId: binding.kind === "slackSharedInstallationV1" ? "U1" : "2" },
                    new Date(Date.now() + 60_000)) } }),
        });
        const left = await approve(ACCOUNT_ID, "attempt-0001");

        await expect(approve(ACCOUNT_ID, "attempt-0002", "unproved-installation")).rejects.toMatchObject({ code: "installation_conflict" });
        await expect(approve(otherAccountId, "attempt-0003")).rejects.toMatchObject({ code: "installation_conflict" });
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: left.webhookEndpointId } }))
            .resolves.toMatchObject({ accountId: ACCOUNT_ID, enabled: true, providerInstallationId });

        const again = await approve(ACCOUNT_ID, "attempt-0004");
        await expect(db.pluginWebhookEndpoint.findMany({ where: { providerInstallationId }, select: { id: true, accountId: true, enabled: true } }))
            .resolves.toEqual([{ id: again.webhookEndpointId, accountId: ACCOUNT_ID, enabled: true }]);
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: left.webhookEndpointId } }))
            .resolves.toMatchObject({ enabled: false, releasedAt: expect.any(Date) });
        await expect(approve(otherAccountId, "attempt-0005")).rejects.toMatchObject({ code: "installation_conflict" });
    });

    it("refuses an unproved shared installation at the persistence owner", async () => {
        await seedAccount();
        await seedSharedInstallationRoute();
        await expect(ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput({ setup: {
                kind: "githubSharedInstallationV1",
                installationId: "123",
                installationAuthorizationRef: "unproved-installation",
            } }),
            contribution: SHARED_CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
        })).rejects.toMatchObject({ code: "installation_conflict" });
        await expect(db.pluginWebhookEndpoint.count()).resolves.toBe(0);
    });

    it("configures a Resend webhook with its issued signing secret without disclosing it", async () => {
        await seedAccount();
        const endpoint = await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, input: ensureInput(), target: TARGET,
            contribution: { ...CONTRIBUTION, verifierKind: "inbound_email_webhook_v1" },
            publicBaseUrl: "https://happier.example",
        });
        expect(endpoint).not.toHaveProperty("oneTimeGeneratedSecret");
        const secret = Buffer.from("resend-fixture-signing-key", "utf8");
        const request = PluginWebhookEndpointCredentialConfigureInputV1Schema.parse({
            webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: endpoint.revision,
            providerSigningSecret: `whsec_${secret.toString("base64")}`,
        });
        await expect(configurePluginWebhookEndpointCredentialV1({ accountId: "another-account", input: request }))
            .rejects.toMatchObject({ code: "endpoint_unavailable" });
        const configured = await configurePluginWebhookEndpointCredentialV1({ accountId: ACCOUNT_ID, input: request });
        expect(configured.kind).toBe("configured");
        expect(configured).not.toHaveProperty("oneTimeGeneratedSecret");
        if (configured.kind !== "configured") throw new Error("Missing Resend signing credential");
        const rawBody = Buffer.from(JSON.stringify({ type: "email.received", data: { message_id: "<resend-fixture@example.test>" } }));
        const timestamp = String(Math.floor(Date.now() / 1000));
        const svixId = "msg_resend_fixture";
        const signature = createHmac("sha256", secret).update(`${svixId}.${timestamp}.`).update(rawBody).digest("base64");
        const opaqueRouteId = new URL(endpoint.publicUrl).pathname.split("/").at(-1)!;
        const prepare = (signature: string) => preparePluginWebhookSignatureVerifierV1({
            opaqueRouteId,
            headers: { "svix-id": svixId, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
        });
        const prepared = await prepare(signature);
        expect(prepared.kind).toBe("ready");
        if (prepared.kind !== "ready") throw new Error("Missing Resend verifier");
        prepared.verifier.update(rawBody);
        await expect(prepared.verifier.verify(rawBody)).resolves.toMatchObject({
            credentialVersionId: configured.credentialVersionId,
            providerDeliveryId: expect.any(String),
        });
    });

    it("configures and rotates a Sentry webhook with the integration client secret", async () => {
        await seedAccount();
        const endpoint = await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, input: ensureInput(), target: TARGET,
            contribution: { ...CONTRIBUTION, verifierKind: "sentry_hmac_sha256_v1" },
            publicBaseUrl: "https://happier.example",
        });
        expect(endpoint).not.toHaveProperty("oneTimeGeneratedSecret");
        const credentials = { webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: endpoint.revision };
        const secret = "ff00b52a25a34087a053c20de4ca04fd";
        await expect(configurePluginWebhookEndpointCredentialV1({ accountId: ACCOUNT_ID, input: credentials }))
            .rejects.toMatchObject({ code: "endpoint_unavailable" });
        const configured = await configurePluginWebhookEndpointCredentialV1({
            accountId: ACCOUNT_ID, input: { ...credentials, providerSigningSecret: secret },
        });
        expect(configured.kind).toBe("configured");
        expect(configured).not.toHaveProperty("oneTimeGeneratedSecret");
        const status = await readPluginWebhookAccountStatusV1({
            accountId: ACCOUNT_ID, projection: "safe", input: { pageSize: 10, deadLetterPageSize: 10 },
        });
        expect(status.endpoints).toContainEqual(expect.objectContaining({
            webhookEndpointId: endpoint.webhookEndpointId, providerSigningSecretRequired: true,
        }));
        expect(JSON.stringify(status)).not.toContain(secret);
        const rawBody = Buffer.from('{"action":"created","data":{"issue":{"id":"123"}}}');
        const verify = async (signingSecret: string) => {
            const prepared = await preparePluginWebhookSignatureVerifierV1({
                opaqueRouteId: new URL(endpoint.publicUrl).pathname.split("/").at(-1)!,
                headers: {
                    "sentry-hook-signature": createHmac("sha256", signingSecret).update(rawBody).digest("hex"),
                    "sentry-hook-resource": "issue",
                    "request-id": "sentry-fixture-request",
                },
            });
            if (prepared.kind !== "ready") throw new Error("Missing Sentry verifier");
            prepared.verifier.update(rawBody);
            return await prepared.verifier.verify(rawBody);
        };
        await expect(verify(secret)).resolves.toMatchObject({ credentialVersionId: configured.credentialVersionId });
        await expect(verify("wrong-client-secret")).resolves.toBeNull();

        const replacement = "46e31cc960d04c91af6cb8669bfb25ab";
        const rotated = await rotatePluginWebhookEndpointCredentialV1({
            accountId: ACCOUNT_ID,
            input: { ...credentials, expectedRevision: configured.revision, providerSigningSecret: replacement },
        });
        expect(rotated).not.toHaveProperty("oneTimeGeneratedSecret");
        await expect(verify(replacement)).resolves.toMatchObject({ credentialVersionId: rotated.credentialVersionId });
        await expect(verify(secret)).resolves.toMatchObject({ credentialVersionId: configured.credentialVersionId });
        await finishPluginWebhookEndpointCredentialRotationV1({
            accountId: ACCOUNT_ID,
            input: { ...credentials, expectedRevision: rotated.revision,
                expectedPreviousCredentialVersionId: rotated.previousCredentialVersionId },
        });
        await expect(verify(secret)).resolves.toBeNull();
    });

    it("releases a GitHub installation on a verified uninstall and permits a fresh binding", async () => {
        await seedAccount();
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: "wh_route_github_uninstall",
                routingKind: "providerInstallation",
                verifierKind: "github_hmac_sha256_v1",
                operatorPluginId: SHARED_CONTRIBUTION.pluginId,
                operatorWebhookContributionId: SHARED_CONTRIBUTION.localId,
            },
        });
        const secret = "shared-github-installation-secret";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, secret, credentialVersionId: "github-uninstall-current" });
        const input = ensureInput({ setup: {
            kind: "githubSharedInstallationV1",
            installationId: "123",
            installationAuthorizationRef: await authorizeFixtureInstallation(route.id),
        } });
        const binding = {
            accountId: ACCOUNT_ID,
            contribution: SHARED_CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            authorizeSharedInstallation: authorizeSharedInstallationV1,
        };
        const first = await ensurePluginWebhookEndpointV1({ ...binding, input });
        const rawBody = Buffer.from(JSON.stringify({ action: "deleted", installation: { id: 123 }, repositories: [], sender: { id: 9 } }));
        const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
        const providerEvent = {
            opaqueRouteId: route.opaqueRouteId,
            rawBody,
            headers: {
                "x-github-event": "installation",
                "x-github-delivery": "github-uninstall-123",
                "x-hub-signature-256": `sha256=${signature}`,
            },
        };
        await expect(ingestPluginWebhookV1(providerEvent)).resolves.toEqual({ kind: "receiptAccepted" });
        await expect(db.pluginWebhookEndpoint.findFirst({ where: { providerInstallationId: "123" } })).resolves.toBeNull();
        const second = await ensurePluginWebhookEndpointV1({
            ...binding,
            input: ensureInput({
                idempotencyKey: "ensure-reinstall-0001",
                setup: { kind: "githubSharedInstallationV1", installationId: "123", installationAuthorizationRef: await authorizeFixtureInstallation(route.id) },
            }),
        });
        expect(second.webhookEndpointId).not.toBe(first.webhookEndpointId);
        await expect(db.pluginWebhookDelivery.count()).resolves.toBe(0);
    });

    it("reads without secret custody, retargets under revision CAS, and idempotently revokes", async () => {
        await seedAccount();
        const created = await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput(),
            contribution: CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example/",
            randomBytes: deterministicRandomBytes(),
        });

        const read = await readPluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            webhookEndpointId: created.webhookEndpointId,
            publicBaseUrl: "https://happier.example",
            resolveTarget: async () => TARGET,
        });
        expect(read).toMatchObject({
            webhookEndpointId: created.webhookEndpointId,
            revision: 1,
            contribution: { pluginId: "acme.github", localId: "github-events" },
            targetMaterialization: TARGET.materialization,
        });
        expect(read).not.toHaveProperty("credential");
        const ensuredChange = await readWebhookChange();

        const nextTarget = {
            materialization: { ...TARGET.materialization, materializationId: "materialization-2" },
            machineInstallationId: "machine-installation-1",
            pluginVersion: "1.1.0",
        } as const;
        await expect(retargetPluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            webhookEndpointId: created.webhookEndpointId,
            expectedRevision: 1,
            idempotencyKey: "retarget-endpoint-0001",
            target: nextTarget,
        })).resolves.toMatchObject({ kind: "retargeted", revision: 2, targetMaterialization: nextTarget.materialization });
        const retargetedChange = await readWebhookChange();
        expect(retargetedChange).toEqual({
            cursor: expect.any(Number),
            hint: { pluginDomain: "webhook", pluginId: "acme.github" },
        });
        expect(retargetedChange.cursor).toBeGreaterThan(ensuredChange.cursor);

        const revoke = {
            accountId: ACCOUNT_ID,
            webhookEndpointId: created.webhookEndpointId,
            expectedRevision: 2,
            idempotencyKey: "revoke-endpoint-0001",
        } as const;
        await expect(revokePluginWebhookEndpointV1(revoke)).resolves.toMatchObject({ kind: "revoked", revision: 3 });
        const revokedChange = await readWebhookChange();
        expect(revokedChange.cursor).toBeGreaterThan(retargetedChange.cursor);
        await expect(revokePluginWebhookEndpointV1(revoke)).resolves.toMatchObject({ kind: "revoked", revision: 3 });
        await expect(readWebhookChange()).resolves.toEqual(revokedChange);
    });

    it("keeps an endpoint a trigger still receives through when only an unused one may be revoked", async () => {
        await seedAccount();
        const created = await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, input: ensureInput(), contribution: CONTRIBUTION, target: TARGET,
            publicBaseUrl: "https://happier.example/", randomBytes: deterministicRandomBytes(),
        });
        await db.automation.create({ data: {
            id: "automation-shares-endpoint", accountId: ACCOUNT_ID, name: "On push", enabled: true, templateCiphertext: "{}",
            triggers: { create: {
                id: "trigger-shares-endpoint", kind: "pluginEvent", enabled: false, revision: 0,
                eventPluginId: "acme.github", eventLocalId: "push", observationTransport: "durablePush",
                sourceSelectorId: "repository", sourceContractVersion: 1, observationStartsAt: new Date(),
                webhookEndpointId: created.webhookEndpointId, definitionEnvelope: "{}",
            } },
        } });
        const revoke = (idempotencyKey: string) => revokePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID, webhookEndpointId: created.webhookEndpointId, expectedRevision: 1, idempotencyKey, onlyIfUnused: true,
        });

        await expect(revoke("connection-deleted-0001")).resolves.toMatchObject({ kind: "inUse", revision: 1 });
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: created.webhookEndpointId } }))
            .resolves.toMatchObject({ enabled: true, revokedAt: null, revision: 1 });

        await db.automationTrigger.update({ where: { id: "trigger-shares-endpoint" }, data: {
            deletedAt: new Date(), definitionEnvelope: null, observationTransport: null,
            webhookEndpointId: null, observationStartsAt: null,
        } });
        // The answer above settled nothing: the same request now goes through.
        await expect(revoke("connection-deleted-0001")).resolves.toMatchObject({ kind: "revoked", revision: 2 });
        // Events the provider still sends are refused before anything is read or stored.
        await expect(preparePluginWebhookSignatureVerifierV1({
            opaqueRouteId: new URL(created.publicUrl).pathname.split("/").at(-1)!, method: "POST", headers: {},
        })).resolves.toMatchObject({ kind: "rejected", statusCode: 404 });
    });

    it("rotates and explicitly retires Account-route credentials under endpoint revision CAS", async () => {
        await seedAccount();
        const created = await ensurePluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            input: ensureInput(),
            contribution: CONTRIBUTION,
            target: TARGET,
            publicBaseUrl: "https://happier.example",
            randomBytes: deterministicRandomBytes(),
        });
        const now = new Date("2026-08-10T12:00:00.000Z");
        const rotated = await rotatePluginWebhookEndpointCredentialV1({
            accountId: ACCOUNT_ID,
            input: {
                webhookEndpointId: created.webhookEndpointId,
                expectedRevision: 1,
            },
            randomBytes: deterministicRandomBytes(),
            now,
        });
        expect(rotated).toMatchObject({
            kind: "rotated",
            webhookEndpointId: created.webhookEndpointId,
            revision: 2,
            oneTimeGeneratedSecret: expect.any(String),
            previousAcceptUntilMs: now.getTime() + 24 * 60 * 60 * 1_000,
        });
        const rotatedChange = await readWebhookChange();
        expect(rotatedChange).toEqual({
            cursor: expect.any(Number),
            hint: { pluginDomain: "webhook", pluginId: "acme.github" },
        });

        await expect(finishPluginWebhookEndpointCredentialRotationV1({
            accountId: ACCOUNT_ID,
            input: {
                webhookEndpointId: created.webhookEndpointId,
                expectedRevision: 2,
                expectedPreviousCredentialVersionId: rotated.previousCredentialVersionId,
            },
        })).resolves.toEqual({
            kind: "retired",
            webhookEndpointId: created.webhookEndpointId,
            revision: 3,
        });
        const retiredChange = await readWebhookChange();
        expect(retiredChange.cursor).toBeGreaterThan(rotatedChange.cursor);
        const route = await db.pluginWebhookRoute.findFirstOrThrow({
            where: { accountEndpointId: created.webhookEndpointId },
            select: { previousCredentialId: true },
        });
        expect(route.previousCredentialId).toBeNull();
    });

    it("creates through the facade and refuses a retarget after the endpoint contribution retires", async () => {
        await seedAccount();
        const manifest = {
            schemaVersion: 2,
            id: "acme.github",
            version: "1.0.0",
            displayName: "GitHub",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                actions: [{
                    id: "handle-webhook",
                    title: "Handle webhook",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                }],
                webhooks: [{
                    id: "github-events",
                    title: "GitHub events",
                    verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                    handlerAction: { localId: "handle-webhook" },
                }],
            },
        } as const;
        const releaseFacts = normalizePluginReleaseFactsV1({
            ref: { pluginId: "acme.github", version: "1.0.0" },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: manifest,
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: {
                archiveDigestSha256: `sha256:${"d".repeat(64)}`,
                resources: [],
            },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: TARGET.machineInstallationId,
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: {
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: "acme.github",
                desiredVersion: "1.0.0",
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: "acme.github",
                version: "1.0.0",
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                normalizedManifest: releaseFacts.normalizedManifest,
                collectionContracts: [],
                uiSlots: [],
                packageAssetArchive: releaseFacts.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: "srv_endpointStoreCurrent1",
                machineId: "machine-1",
                materializationId: "materialization-1",
                pluginId: "acme.github",
                version: "1.0.0",
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });

        const actions = createPluginWebhookEndpointActionsV1();
        const created = await actions.ensure({ accountId: ACCOUNT_ID, input: ensureInput() });
        expect(created).toMatchObject({
            revision: 1,
            readiness: "providerConfirmationRequired",
        });
        const address = { accountId: ACCOUNT_ID, input: { webhookEndpointId: created.webhookEndpointId } };
        const read = await captureSqliteTransactionModes('Machine', () => actions.read(address));
        expect(read.result).toMatchObject({ revision: 1, targetMaterialization: TARGET.materialization });
        const { webhookContribution, targetMaterialization, sourceInstanceId, setup } = ensureInput();
        const correspondence = await captureSqliteTransactionModes('PluginWebhookEndpoint', () => actions.checkCorrespondence({
            accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId,
            input: { webhookEndpointId: created.webhookEndpointId, webhookContribution, targetMaterialization, sourceInstanceId, setup },
        }));
        expect(correspondence.result).toMatchObject({ kind: 'ready', revision: 1 });
        expect(correspondence.result).not.toHaveProperty('publicUrl');
        await expect(actions.checkCorrespondence({
            accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId,
            input: { webhookEndpointId: created.webhookEndpointId, webhookContribution, targetMaterialization, sourceInstanceId, setup, includePublicUrl: true },
        })).resolves.toMatchObject({ kind: 'ready', revision: 1, publicUrl: created.publicUrl });
        // Reading never waits for the SQLite writer.
        expect([read.writeTransactions, correspondence.writeTransactions]).toEqual([0, 0]);

        const nextTarget = {
            ...TARGET.materialization,
            machineId: "machine-2",
            materializationId: "materialization-2",
        } as const;
        await db.machine.create({
            data: {
                id: nextTarget.machineId,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: "machine-installation-2",
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: {
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: "srv_endpointStoreCurrent1",
                machineId: nextTarget.machineId,
                materializationId: nextTarget.materializationId,
                pluginId: nextTarget.pluginId,
                version: "1.0.0",
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });
        const routingEndpoint = await actions.ensure({
            accountId: ACCOUNT_ID,
            input: ensureInput({ sourceInstanceId: "source-routing", idempotencyKey: "ensure-routing-endpoint-0001" }),
        });
        const routingInput = PluginWebhookEndpointConvergeTargetInputV1Schema.parse({
            webhookEndpointId: routingEndpoint.webhookEndpointId,
            webhookContribution: ensureInput().webhookContribution,
            sourceInstanceId: "source-routing",
            setup: ensureInput().setup,
            desiredTargetRouting: { serverIdentityId: "srv_endpointStoreCurrent1", machineId: nextTarget.machineId },
            targetIntentEpoch: 2,
        });
        await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId, input: routingInput }))
            .resolves.toMatchObject({ kind: "converged", revision: 2, targetMaterialization: nextTarget });
        const routingChange = await readWebhookChange();
        await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId, input: routingInput }))
            .resolves.toMatchObject({ kind: "converged", revision: 2, targetMaterialization: nextTarget });
        expect(await readWebhookChange()).toEqual(routingChange);
        // Full-ref callers keep the original equal-epoch correspondence rule.
        await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId,
            input: PluginWebhookEndpointConvergeTargetInputV1Schema.parse({
                webhookEndpointId: routingEndpoint.webhookEndpointId,
                webhookContribution: ensureInput().webhookContribution,
                sourceInstanceId: "source-routing",
                setup: ensureInput().setup,
                desiredTargetMaterialization: TARGET.materialization,
                targetIntentEpoch: 2,
            }),
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });

        const foreignAccountId = "account-webhook-foreign-target";
        await db.account.create({ data: { id: foreignAccountId, encryptionMode: "plain" } });
        await db.accountPluginIntent.create({ data: { accountId: foreignAccountId, pluginId: "acme.github",
            desiredVersion: "1.0.0", enabled: true, writableCollections: [] } });
        await db.accountPluginRelease.create({ data: {
            accountId: foreignAccountId, pluginId: "acme.github", version: "1.0.0",
            archiveDigestSha256: releaseFacts.archiveDigestSha256,
            normalizedManifest: releaseFacts.normalizedManifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: releaseFacts.packageAssetArchive,
        } });
        await db.machine.create({ data: { id: "machine-foreign", accountId: foreignAccountId, metadata: "{}",
            installationId: "installation-foreign", pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.pluginMachineMaterialization.create({ data: {
            accountId: foreignAccountId, serverIdentityId: "srv_endpointStoreCurrent1", machineId: "machine-foreign",
            materializationId: "materialization-foreign", pluginId: "acme.github", version: "1.0.0",
            sourceClass: "registryPackage", portableRelease: true,
            archiveDigestSha256: releaseFacts.archiveDigestSha256,
            uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date(),
        } });
        const moveEndpoint = await actions.ensure({
            accountId: ACCOUNT_ID,
            input: ensureInput({ sourceInstanceId: "source-retarget", idempotencyKey: "ensure-retarget-endpoint-0001" }),
        });
        const move = PluginWebhookEndpointRetargetInputV1Schema.parse({
            webhookEndpointId: moveEndpoint.webhookEndpointId,
            expectedRevision: moveEndpoint.revision,
            targetMaterialization: nextTarget,
            idempotencyKey: "retarget-endpoint-facade-0001",
        });
        await expect(actions.retarget({
            accountId: ACCOUNT_ID,
            input: { ...move, targetMaterialization: { ...nextTarget, machineId: "machine-foreign", materializationId: "materialization-foreign" } },
        })).rejects.toMatchObject({ code: "endpoint_unavailable" });
        await expect(actions.read({ accountId: ACCOUNT_ID, input: { webhookEndpointId: move.webhookEndpointId } }))
            .resolves.toMatchObject({ revision: move.expectedRevision, targetMaterialization: TARGET.materialization });
        for (const desiredTargetRouting of [
            { serverIdentityId: "srv_otherHome", machineId: nextTarget.machineId },
            { serverIdentityId: "srv_endpointStoreCurrent1", machineId: "missing-machine" },
            { serverIdentityId: "srv_endpointStoreCurrent1", machineId: "machine-foreign" },
        ]) {
            await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId,
                input: PluginWebhookEndpointConvergeTargetInputV1Schema.parse({ ...routingInput, desiredTargetRouting }),
            })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        }
        await db.pluginMachineMaterialization.update({
            where: { machineId_materializationId: { machineId: nextTarget.machineId, materializationId: nextTarget.materializationId } },
            data: { enabled: false },
        });
        await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId, input: routingInput }))
            .resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        // A daemon's new installed occurrence does not change the controller's
        // desired Machine or intent epoch. The endpoint follows current facts.
        await db.pluginMachineMaterialization.update({
            where: { machineId_materializationId: { machineId: nextTarget.machineId, materializationId: nextTarget.materializationId } },
            data: { enabled: true, materializationId: "materialization-reinstalled" },
        });
        await expect(actions.convergeTarget({ accountId: ACCOUNT_ID, callerPluginId: CONTRIBUTION.pluginId, input: routingInput }))
            .resolves.toMatchObject({ kind: "converged", revision: 3,
                targetMaterialization: { ...nextTarget, materializationId: "materialization-reinstalled" } });
        const retiredFacts = normalizePluginReleaseFactsV1({
            ref: { pluginId: "acme.github", version: "1.0.0" },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: {
                ...manifest,
                contributes: { ...manifest.contributes, webhooks: [] },
            },
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: releaseFacts.packageAssetArchive,
        });
        await db.accountPluginRelease.update({
            where: {
                accountId_pluginId_version: {
                    accountId: ACCOUNT_ID,
                    pluginId: "acme.github",
                    version: "1.0.0",
                },
            },
            data: { normalizedManifest: retiredFacts.normalizedManifest },
        });

        await expect(actions.retarget({
            accountId: ACCOUNT_ID,
            input: {
                webhookEndpointId: created.webhookEndpointId,
                expectedRevision: 1,
                targetMaterialization: { ...nextTarget, materializationId: "materialization-reinstalled" },
                idempotencyKey: "retarget-retired-contribution-0001",
            },
        })).resolves.toEqual({ kind: "incompatible", currentRevision: 1 });
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id: created.webhookEndpointId },
            select: { revision: true, targetMachineId: true, targetMaterializationId: true },
        })).resolves.toEqual({
            revision: 1,
            targetMachineId: TARGET.materialization.machineId,
            targetMaterializationId: TARGET.materialization.materializationId,
        });
    });
});
