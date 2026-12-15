import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    SavedSecretResourceStoredContentV1Schema,
    type SavedSecretResourceContentV1,
} from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { createFetchPluginHttpRuntime, type HttpService } from "@happier-dev/cli-common/plugins/http";
import { formatPluginWebhookEndpointIdV1, type PluginWebhookTelegramStatusNoticeBindingV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import * as logModule from "@/utils/logging/log";
import {
    mintManagedMachineSecretUseInTx,
    mintPluginWebhookSecretUseInTx,
} from "@/app/account/savedSecrets/admittedSecretUse";

import { inReadSnapshot } from "@/storage/inTx";

import {
    readConnectionWorkerSecretInTx,
    readRuntimeWorkerWakeSecretInTx,
    runHostedTelegramStatusNotice,
} from "./hostedWorkerExecution";

const platformRunnerSpecifier = "@happier-dev/deployments/platform";
const loadPlatformRunner = () => import(/* @vite-ignore */ platformRunnerSpecifier) as Promise<typeof import("@happier-dev/deployments/platform")>;

type HostedWorkerSecretConsentV1 = NonNullable<Extract<SavedSecretResourceContentV1, { v: 1 }>["hostedWorkerConsents"]>[number];

function encodePlainV1(
    resourceId: string,
    name: string,
    value: string,
    hostedWorkerConsents: readonly HostedWorkerSecretConsentV1[] = [],
): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 1,
                name,
                kind: "token",
                value,
                ...(hostedWorkerConsents.length > 0 ? { hostedWorkerConsents: [...hostedWorkerConsents] } : {}),
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

async function seedWebhookEndpoint(accountId: string, binding?: PluginWebhookTelegramStatusNoticeBindingV1) {
    const route = await db.pluginWebhookRoute.create({
        data: { opaqueRouteId: randomUUID(), verifierKind: "telegram_secret_token_v1", routingKind: "accountEndpoint" },
    });
    return await db.pluginWebhookEndpoint.create({ data: {
        id: formatPluginWebhookEndpointIdV1(randomBytes(16)), accountId, pluginId: "happier.channel.telegram",
        routeId: route.id, routingKind: route.routingKind, ...(binding ? { telegramStatusNoticeBinding: binding } : {}),
    } });
}

function hostedProviderFixtureIo(fetchProvider: typeof fetch, token: string) {
    const transport = createFetchPluginHttpRuntime(fetchProvider);
    const http: Pick<HttpService, 'request'> = {
        request({ credentialBinding: _credentialBinding, ...request }, options) {
            return transport.request({ ...request, headers: { ...request.headers, authorization: `Bearer ${token}` } }, options);
        },
    };
    return { http, signal: new AbortController().signal, now: Date.now };
}

describe("hostedWorkerExecution (narrow-privilege worker classes + domain-minted AdmittedSecretUse)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-hosted-worker-exec-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("only sends a Home-authored notice using the durable endpoint binding and preserves transport uncertainty", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const resourceId = randomUUID();
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: account.id, displayName: "Telegram", kind: "token", revision: 1,
            encryptionMode: "plain",
            storedContent: encodePlainV1(resourceId, "Telegram", "123456:hosted-test", [
                { service: "always_on", purpose: "channel_status_notice" },
            ]),
        } });
        const binding = { resourceId, resourceRevision: 1, botId: "123456" };
        const endpoint = await seedWebhookEndpoint(account.id, binding);
        const send = vi.fn<typeof fetch>(async (url, init) => {
            expect(String(url)).toBe("https://api.telegram.org/bot123456:hosted-test/sendMessage");
            expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toMatchObject({
                chat_id: "77", text: "Waking your machine…",
            });
            return Response.json({ ok: true, result: { message_id: 7 } });
        });
        const job = {
            requesterAccountId: account.id, jobId: "delivery-1", bindingId: endpoint.id,
            binding, chatId: "77", expiresAt: new Date(Date.now() + 60_000),
            signal: new AbortController().signal,
        };
        await expect(runHostedTelegramStatusNotice(job, send)).resolves.toEqual({ kind: "delivered" });
        send.mockRejectedValueOnce(new Error("acknowledgement lost"));
        await expect(runHostedTelegramStatusNotice(job, send)).resolves.toEqual({ kind: "outcomeUnknown" });
        await db.savedSecretResource.update({ where: { id: resourceId }, data: { revision: 2 } });
        await expect(runHostedTelegramStatusNotice(job, send)).resolves.toEqual({ kind: "refused", error: "resource_changed" });
        expect(send).toHaveBeenCalledTimes(2);
    });

    it("isolates secret access by worker class, propagates Lane 4 typed refusals, and never leaks plaintext into audit logs", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const outsider = await db.account.create({
            data: { publicKey: `pk-outsider-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });

        const cloudCredId = `sec-cloud-${randomUUID().slice(0, 8)}`;
        const telegramCredId = `sec-tg-${randomUUID().slice(0, 8)}`;
        const noOptInId = `sec-noopt-${randomUUID().slice(0, 8)}`;

        await db.savedSecretResource.createMany({
            data: [
                {
                    id: cloudCredId,
                    ownerAccountId: owner.id,
                    displayName: "Hetzner Cloud Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(cloudCredId, "Hetzner Cloud Token", "hetzner-master-secret-999", [
                        { service: "always_on", purpose: "cloud_machine_wake" },
                    ]),
                },
                {
                    id: telegramCredId,
                    ownerAccountId: owner.id,
                    displayName: "Telegram Bot Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(telegramCredId, "Telegram Bot Token", "123456:telegram-secret-abc", [
                        { service: "always_on", purpose: "webhook_ingress" },
                    ]),
                },
                {
                    id: noOptInId,
                    ownerAccountId: owner.id,
                    displayName: "Local Only Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(noOptInId, "Local Only Token", "never-hosted-secret", []),
                },
            ],
        });

        const managedMachine = await db.managedMachine.create({
            data: {
                homeId: "home-1",
                custodianAccountId: owner.id,
                admittedActionRequestId: `act-${randomUUID().slice(0, 8)}`,
                admittedInput: {},
                launch: {},
                retention: { kind: "until-delete" },
                wakeOnAcceptedMessage: false,
                bootstrapCredentialRef: { resourceId: cloudCredId, resourceRevision: 1 },
            },
            select: { id: true },
        });
        const endpoint = await seedWebhookEndpoint(owner.id);

        const now = new Date();
        const future = new Date(now.getTime() + 60_000);
        const logSpy = vi.spyOn(logModule, "log");
        try {
            await inReadSnapshot(async (tx) => {
                const wakeAdmission = await mintManagedMachineSecretUseInTx(tx, {
                    managedMachineId: managedMachine.id,
                    requesterAccountId: owner.id,
                    resourceId: cloudCredId,
                    expectedRevision: 1,
                    jobId: "job-1",
                    workerIdentity: "runtime_worker",
                    expiresAt: future,
                    now,
                });
                expect(wakeAdmission.ok).toBe(true);
                if (!wakeAdmission.ok) throw new Error("expected wake admission");

                const ingressAdmission = await mintPluginWebhookSecretUseInTx(tx, {
                    endpointId: endpoint.id,
                    requesterAccountId: owner.id,
                    resourceId: telegramCredId,
                    expectedRevision: 1,
                    jobId: "job-2",
                    purpose: "webhook_ingress",
                    workerIdentity: "connection_worker",
                    expiresAt: future,
                    now,
                });
                expect(ingressAdmission.ok).toBe(true);
                if (!ingressAdmission.ok) throw new Error("expected ingress admission");

                const noOptInAdmission = await mintPluginWebhookSecretUseInTx(tx, {
                    endpointId: endpoint.id,
                    requesterAccountId: owner.id,
                    resourceId: noOptInId,
                    expectedRevision: 1,
                    jobId: "job-3",
                    purpose: "webhook_ingress",
                    workerIdentity: "connection_worker",
                    expiresAt: future,
                    now,
                });
                expect(noOptInAdmission.ok).toBe(true);
                if (!noOptInAdmission.ok) throw new Error("expected noOptIn admission");

                await expect(readRuntimeWorkerWakeSecretInTx(tx, wakeAdmission.value))
                    .resolves.toMatchObject({ ok: true, value: { secretValue: "hetzner-master-secret-999" } });
                await expect(readConnectionWorkerSecretInTx(tx, ingressAdmission.value))
                    .resolves.toMatchObject({ ok: true, value: { secretValue: "123456:telegram-secret-abc" } });

                // @ts-expect-error The runtime controller rejects a connection worker's admission.
                await expect(readRuntimeWorkerWakeSecretInTx(tx, ingressAdmission.value))
                    .resolves.toEqual({ ok: false, error: "worker_class_purpose_forbidden" });
                // @ts-expect-error The connection worker rejects a runtime controller's admission.
                await expect(readConnectionWorkerSecretInTx(tx, wakeAdmission.value))
                    .resolves.toEqual({ ok: false, error: "worker_class_purpose_forbidden" });
                // @ts-expect-error A historical deployment owner cannot authorize runtime wake.
                await expect(readRuntimeWorkerWakeSecretInTx(tx, { ...wakeAdmission.value, domainOwner: "deployment_environment" }))
                    .resolves.toEqual({ ok: false, error: "worker_class_purpose_forbidden" });
                await expect(readConnectionWorkerSecretInTx(tx, { ...ingressAdmission.value, domainOwner: "managed_machine" }))
                    .resolves.toEqual({ ok: false, error: "worker_class_purpose_forbidden" });
                await expect(readRuntimeWorkerWakeSecretInTx(tx, {
                    ...wakeAdmission.value,
                    // @ts-expect-error Hosted Home provisioning is outside Always-On.
                    purpose: "hosted_home_provision",
                })).resolves.toEqual({ ok: false, error: "worker_class_purpose_forbidden" });

                // Outsider cannot mint against owner's endpoint
                await expect(mintPluginWebhookSecretUseInTx(tx, {
                    endpointId: endpoint.id,
                    requesterAccountId: outsider.id,
                    resourceId: noOptInId,
                    expectedRevision: 1,
                    jobId: "job-outsider",
                    purpose: "webhook_ingress",
                    workerIdentity: "connection_worker",
                    expiresAt: future,
                    now,
                })).resolves.toEqual({ ok: false, error: "binding_not_found" });

                // Secret without scoped consent refused
                await expect(readConnectionWorkerSecretInTx(tx, noOptInAdmission.value))
                    .resolves.toEqual({ ok: false, error: "hosted_worker_use_not_allowed" });
            });
            const serializedLogs = JSON.stringify(logSpy.mock.calls);
            expect(serializedLogs).toContain("hosted_worker_secret_read");
            expect(serializedLogs).not.toContain("hetzner-master-secret-999");
            expect(serializedLogs).not.toContain("123456:telegram-secret-abc");
            expect(serializedLogs).not.toContain("never-hosted-secret");
        } finally {
            logSpy.mockRestore();
        }
    });

    it("bounds Railway rollback to the admitted project through its hosted API", async () => {
        const connectedAccount = { service: { pluginId: "happier.machine.railway", localId: "railway-account" }, accountId: "fixture" };
        const coordinates = { projectId: "railway-project", environmentId: "railway-environment", serviceId: "railway-service" };
        const input = { v: 1, serverId: "home", environmentId: "environment", expectedRevision: 1,
            targetLinkId: "link", expectedTargetLinkRevision: 1, deploymentId: "receipt", expectedDeploymentRevision: 1,
            actionOperationId: "operation", credentialRef: connectedAccount,
            credentialPrincipal: { kind: "account", accountId: "account",
                purpose: { consumer: { pluginId: "happier.deploy.railway", localId: "targets-inspect-v1" }, purpose: "cloud-api" },
                target: { kind: "account", account: connectedAccount } },
            providerIdentity: { providerAccountId: coordinates.projectId, providerResourceId: coordinates.serviceId, providerEnvironment: coordinates.environmentId },
            providerEnvironment: { kind: "native", selection: coordinates },
            priorDeployment: { environmentId: "environment", deploymentId: "prior", expectedRevision: 1, providerDeploymentId: "deployment-railway" },
        };
        let projectId = "other-project";
        const requests: string[] = [];
        const send: typeof fetch = async (url, init) => {
            expect(String(url)).toBe("https://backboard.railway.com/graphql/v2");
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer railway-fixture-token");
            const payload = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
            if (payload.query.includes("deploymentRollback(")) {
                requests.push("rollback");
                return Response.json({ data: { deploymentRollback: true } });
            }
            requests.push("read");
            return Response.json({ data: { deployment: { ...coordinates, projectId, id: "deployment-railway", status: "SUCCESS" } } });
        };
        const { runPlatformTargetRole } = await loadPlatformRunner();
        const run = () => runPlatformTargetRole("happier.deploy.railway/railway", "rollback", input, hostedProviderFixtureIo(send, "railway-fixture-token"));
        await expect(run()).rejects.toMatchObject({ code: "target_mismatch" });
        expect(requests).toEqual(["read"]);
        projectId = coordinates.projectId;
        const result = await run();
        expect(result).toMatchObject({ state: "outcome_unknown" });
        expect(result).not.toHaveProperty("providerDeploymentId");
        expect(requests).toEqual(["read", "read", "rollback"]);
    });

    it("preserves Cloudflare Worker activation when public address probing is outside the API worker's scope", async () => {
        const connectedAccount = { service: { pluginId: "happier.deploy.cloudflare", localId: "cloudflare" }, accountId: "fixture" };
        const providerAccount = "a".repeat(32);
        const workerTag = "b".repeat(32);
        const build = { build_uuid: "build-1", status: "stopped", build_outcome: "success" };
        const apiResponses = new Map<string, unknown>([
            ["/builds/builds/build-1", build],
            ["/workers/scripts/app/deployments", { deployments: [{ versions: [{ version_id: "serving", percentage: 100 }] }] }],
            ["/builds/builds", { builds: { serving: build } }],
            ["/workers/scripts/app/subdomain", { enabled: true }],
            ["/workers/subdomain", { subdomain: "fixture" }],
        ]);
        const send = vi.fn<typeof fetch>(async (url, init) => {
            const target = new URL(String(url));
            expect(target.origin).toBe("https://api.cloudflare.com");
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer cloudflare-fixture-token");
            const path = target.pathname.replace(`/client/v4/accounts/${providerAccount}`, "");
            expect(apiResponses.has(path)).toBe(true);
            return Response.json({ success: true, result: apiResponses.get(path) });
        });
        const { runPlatformTargetRole } = await loadPlatformRunner();
        const outcome = await runPlatformTargetRole("happier.deploy.cloudflare/cloudflare-workers", "observe", { v: 1, serverId: "home", environmentId: "environment", expectedRevision: 1,
                targetLinkId: "link", expectedTargetLinkRevision: 1, deploymentId: "receipt", expectedDeploymentRevision: 1,
                actionOperationId: "operation", credentialRef: connectedAccount,
                credentialPrincipal: { kind: "account", accountId: "account",
                    purpose: { consumer: { pluginId: "happier.deploy.cloudflare", localId: "workers-observe" }, purpose: "deploy.manage" },
                    target: { kind: "account", account: connectedAccount } },
                providerIdentity: { providerAccountId: providerAccount, providerResourceId: workerTag, providerEnvironment: "script:app" },
                providerEnvironment: { kind: "native", selection: { kind: "script", scriptName: "app" } },
                providerDeploymentId: "build-1",
        }, hostedProviderFixtureIo(send, "cloudflare-fixture-token"));
        expect(outcome).toMatchObject({ state: "succeeded", providerDeploymentId: "build-1" });
        expect(outcome).not.toHaveProperty("urls");
    });
});
