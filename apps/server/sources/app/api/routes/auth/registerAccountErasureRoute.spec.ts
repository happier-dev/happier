import { injectJson } from "@/testkit/injectJson";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1, AccountErasureErrorV1Schema } from "@happier-dev/protocol/auth/accountErasure";
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1,
    AccountErasurePreviewResponseV1Schema } from "@happier-dev/protocol/auth/accountErasureReview";
import { MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1 } from "@happier-dev/protocol/machines/managed/repairBrokerV1";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

import { auth } from "@/app/auth/auth";
import { startRetentionWorker } from "@/app/retention/runtime/startRetentionWorker";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import * as blobFiles from "@/storage/blob/files";
import { registerAccountErasureRoute } from "./registerAccountErasureRoute";

describe("registerAccountErasureRoute", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-erasure-route-",
            initEncrypt: true,
            initAuth: true,
        });
    }, 120_000);
    afterAll(async () => await harness.close());
    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        await db.uploadedFile.deleteMany();
        await db.accountEncryptionTransition.deleteMany();
        await db.deployment.deleteMany();
        await db.deploymentTargetLink.deleteMany();
        await db.deploymentEnvironment.deleteMany();
        await db.projectSource.deleteMany();
        await db.artifact.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    it("includes each renewing store's cancellation link in the erasure preview", async () => {
        await createAccount("store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const fetchImpl = vi.fn(async () => Response.json({ subscriber: {
            management_url: "https://apps.apple.com/account/subscriptions",
            entitlements: {}, non_subscriptions: {}, subscriptions: {
                monthly: { purchase_date: "2026-12-01T00:00:00Z", store: "app_store", is_sandbox: false,
                    refunded_at: null, expires_date: "2099-01-01T00:00:00Z", grace_period_expires_date: null,
                    unsubscribe_detected_at: null },
                monthlyGoogle: { purchase_date: "2026-12-01T00:00:00Z", store: "play_store", is_sandbox: false,
                    refunded_at: null, expires_date: "2099-01-01T00:00:00Z", grace_period_expires_date: null,
                    unsubscribe_detected_at: null },
                monthlyAmazon: { purchase_date: "2026-12-01T00:00:00Z", store: "amazon", is_sandbox: false,
                    refunded_at: null, expires_date: "2099-01-01T00:00:00Z", grace_period_expires_date: null,
                    unsubscribe_detected_at: null },
            },
        } }));
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const response = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "store-subscriber" } });
            expect(response.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(response.json()).storeCancellations).toEqual([
                { store: "amazon", url: "https://www.amazon.com/gp/mas/your-account/myapps/yoursubscriptions" },
                { store: "app_store", url: "https://apps.apple.com/account/subscriptions" },
                { store: "play_store", url: "https://play.google.com/store/account/subscriptions" },
            ]);
        });
        expect(fetchImpl).toHaveBeenCalledOnce();
    });

    it("still offers store cancellation when RevenueCat omits its subscriber-wide management URL", async () => {
        await createAccount("store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const fetchImpl: typeof fetch = async () => Response.json({ subscriber: {
            management_url: null, entitlements: {}, non_subscriptions: {}, subscriptions: {
                monthly: { purchase_date: "2026-12-01T00:00:00Z", store: "play_store", is_sandbox: false,
                    refunded_at: null, expires_date: "2099-01-01T00:00:00Z", grace_period_expires_date: null,
                    unsubscribe_detected_at: null },
            },
        } });
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const response = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "store-subscriber" } });
            expect(response.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(response.json()).storeCancellations).toEqual([
                { store: "play_store", url: "https://play.google.com/store/account/subscriptions" },
            ]);
        });
    });

    it("returns store cancellation links before a direct API erasure and deletes after explicit acknowledgment", async () => {
        await createAccount("store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const fetchImpl = vi.fn(async () => Response.json({ subscriber: {
            entitlements: {}, non_subscriptions: {}, subscriptions: {
                monthly: { purchase_date: "2026-12-01T00:00:00Z", store: "app_store", is_sandbox: false,
                    refunded_at: null, expires_date: "2099-01-01T00:00:00Z", grace_period_expires_date: null,
                    unsubscribe_detected_at: null },
            },
        } }));
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const request = (payload: unknown) => injectJson(app, { method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers: { "x-test-user-id": "store-subscriber" }, payload });
            const first = await request({ confirmation: "DELETE" });
            expect(first.statusCode).toBe(409);
            expect(AccountErasureErrorV1Schema.parse(first.json())).toMatchObject({ error: "account_erasure_store_cancellation_review_required",
                warning: ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1,
                storeCancellations: [{ store: "app_store", url: "https://apps.apple.com/account/subscriptions" }] });
            expect(await db.account.findUnique({ where: { id: "store-subscriber" } })).not.toBeNull();
            const confirmed = await request({ confirmation: "DELETE", storeCancellationAcknowledged: true });
            expect(confirmed.statusCode).toBe(200);
            expect(await db.account.findUnique({ where: { id: "store-subscriber" } })).toBeNull();
        });
        expect(fetchImpl).toHaveBeenCalledOnce();
    });

    it("keeps store cancellation links available when RevenueCat cannot answer", async () => {
        await createAccount("store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const fetchImpl = vi.fn(async () => { throw new Error("RevenueCat offline"); });
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const headers = { "x-test-user-id": "store-subscriber" };
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, headers });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).storeCancellations).toEqual([
                { store: "amazon", url: "https://www.amazon.com/gp/mas/your-account/myapps/yoursubscriptions" },
                { store: "app_store", url: "https://apps.apple.com/account/subscriptions" },
                { store: "play_store", url: "https://play.google.com/store/account/subscriptions" },
            ]);
            const first = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers, payload: { confirmation: "DELETE" } });
            expect(first.statusCode).toBe(409);
            expect(AccountErasureErrorV1Schema.parse(first.json())).toMatchObject({
                error: "account_erasure_store_cancellation_review_required",
                warning: ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1,
                storeCancellations: AccountErasurePreviewResponseV1Schema.parse(preview.json()).storeCancellations,
            });
            expect(await db.account.findUnique({ where: { id: "store-subscriber" } })).not.toBeNull();
            const confirmed = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers, payload: { confirmation: "DELETE", storeCancellationAcknowledged: true } });
            expect(confirmed.statusCode).toBe(200);
            expect(await db.account.findUnique({ where: { id: "store-subscriber" } })).toBeNull();
        });
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("does not show generic store links when RevenueCat reports no subscriber", async () => {
        await createAccount("no-store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const headers = { "x-test-user-id": "no-store-subscriber" };
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, headers });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).storeCancellations).toBeUndefined();
            const deleted = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers, payload: { confirmation: "DELETE" } });
            expect(deleted.statusCode).toBe(200);
        });
    });

    it("lists the Account's servers whose Repair key may remain only when the deletion flow asks", async () => {
        await createAccount("repair-owner");
        for (const id of ["repair-active", "repair-cleared", "repair-offline"]) {
            await db.machine.create({ data: { id, accountId: "repair-owner", metadata: "{}" } });
        }
        const homeId = await getOrCreateServerIdentityId();
        vi.stubEnv("HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN", randomBytes(32).toString("base64url"));
        vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", "https://broker.test");
        vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN", "broker-submit-token");
        const dispatchKey = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!;
        const repairPublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h";
        // The Repair Broker is a separate private service; the Home reaches it over its authenticated transport.
        const brokerReads: unknown[] = [];
        vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
            expect(url.pathname).toBe(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1);
            const body = JSON.parse(String(init.body)) as { machineId: string };
            brokerReads.push(body);
            if (body.machineId === "repair-offline") throw new Error("broker unreachable");
            if (body.machineId === "repair-cleared") return Response.json({ kind: "not_enrolled" });
            return Response.json({ kind: "active", enrollment: { v: 1, brokerId: "repair-broker", bindingId: randomUUID(),
                homeId, accountId: "repair-owner", machineId: body.machineId, installationId: "installation", credentialRevision: 1,
                proofLifetimeMs: 60_000, repairPublicKey, dispatchKeyId: "dispatch",
                brokerDispatchPublicKey: dispatchKey,
                repairTarget: { address: "repair.example", port: 22, hostKey: repairPublicKey },
                signature: Buffer.alloc(64, 5).toString("base64url") } });
        }));
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app);
        }, async app => {
            const headers = { "x-test-user-id": "repair-owner" };
            const review = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, headers });
            expect(AccountErasurePreviewResponseV1Schema.parse(review.json()).repairCleanup).toBeUndefined();
            expect(brokerReads).toEqual([]);
            const deletion = await app.inject({ method: "GET", headers,
                url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?${ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1}=true` });
            expect(deletion.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(deletion.json()).repairCleanup).toEqual({ machines: [
                { machineId: "repair-active", state: "active" },
                { machineId: "repair-offline", state: "unknown" },
            ] });
            expect(brokerReads).toEqual(["repair-active", "repair-cleared", "repair-offline"].map(machineId => ({
                operation: "read_public_enrollment", homeId, accountId: "repair-owner", machineId })));
        });
    });

    async function createAccount(id: string, homeRole: "member" | "owner" = "member") {
        return db.account.create({ data: { id, publicKey: null, encryptionMode: "plain", homeRole } });
    }

    async function erase(accountId: string, disconnect: (accountId: string) => void, confirmation = "DELETE") {
        let result: { statusCode: number; body: unknown } | undefined;
        await withAuthenticatedTestApp(app => {
            // Socket eviction is an external transport effect; deletion and its
            // authorization/persistence use their real owners.
            app.decorate("disconnectAccountSockets", disconnect);
            registerAccountErasureRoute(app);
        }, async app => {
            const response = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers: { "x-test-user-id": accountId }, payload: { confirmation } });
            result = { statusCode: response.statusCode, body: response.json() };
        });
        return result;
    }

    it("deletes only the authenticated Account and disconnects its sockets after deletion", async () => {
        await createAccount("erased");
        await createAccount("survivor");
        const disconnect = vi.fn((accountId: string) => {
            expect(accountId).toBe("erased");
        });

        expect(await erase("erased", disconnect)).toEqual({ statusCode: 200, body: { status: "deleted", unconfirmedExternalSteps: [] } });
        expect(disconnect).toHaveBeenCalledWith("erased");
        expect(await db.account.findUnique({ where: { id: "erased" } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: "survivor" } })).not.toBeNull();
    });

    it("completes retired self-erasure after storage recovers without an authenticated retry", async () => {
        await createAccount("blob-owner");
        await createAccount("unrelated-disabled");
        await db.account.update({ where: { id: "unrelated-disabled" }, data: { status: "disabled" } });
        await db.uploadedFile.create({ data: { accountId: "blob-owner", path: "retained-public-file" } });
        const remove = vi.spyOn(blobFiles, "deletePublicFile").mockRejectedValue(new Error("Storage unavailable"));
        const token = await auth.createToken("blob-owner", undefined, {
            signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user",
        });
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => {});
            registerAccountErasureRoute(app);
        }, async app => {
            const request = () => app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` }, payload: { confirmation: "DELETE" } });
            const first = await request();
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toEqual({ status: "disabled_pending_completion" });
            expect((await request()).statusCode).toBe(401);
        }, { authentication: "real" });
        expect(await db.account.findUniqueOrThrow({ where: { id: "blob-owner" } })).toMatchObject({ status: "disabled" });
        expect(await db.uploadedFile.count({ where: { accountId: "blob-owner" } })).toBe(1);

        const sweep = async () => {
            let finish!: () => void;
            const finished = new Promise<void>(resolve => { finish = resolve; });
            const worker = startRetentionWorker({ readEnv: async () => ({}), reclaimStorage: async () => finish() });
            try {
                await finished;
                await vi.waitFor(async () => expect(await db.globalLock.count()).toBe(0));
            } finally {
                worker.stop();
            }
        };
        await sweep();
        expect(await db.uploadedFile.count({ where: { accountId: "blob-owner" } })).toBe(1);
        remove.mockResolvedValue(undefined);
        await sweep();
        expect(await db.account.findUnique({ where: { id: "blob-owner" } })).toBeNull();
        expect(await db.uploadedFile.count({ where: { accountId: "blob-owner" } })).toBe(0);
        expect(await db.account.findUnique({ where: { id: "unrelated-disabled" } })).not.toBeNull();

        remove.mockClear();
        await sweep();
        expect(remove).not.toHaveBeenCalled();
    });

    it("returns an actionable ownership conflict and preserves the last Home owner", async () => {
        await createAccount("last-owner", "owner");
        const disconnect = vi.fn();

        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "last-owner" } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(true);
        });

        expect(await erase("last-owner", disconnect)).toEqual({
            statusCode: 409, body: { error: "home_owner_transfer_required" },
        });
        expect(await db.account.findUnique({ where: { id: "last-owner" } })).not.toBeNull();
        expect(disconnect).not.toHaveBeenCalled();
    });

    it("previews an active encryption transition as unsafe for upstream revoke without cancelling it", async () => {
        await createAccount("transition-owner");
        const transition = await db.accountEncryptionTransition.create({ data: {
            accountId: "transition-owner", fromEncryptionMode: "plain", toEncryptionMode: "e2ee",
            sourceAccountVersion: 0, sourceSettingsVersion: 0, status: "preparing", activeAccountId: "transition-owner",
            preparedAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
        } });
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "transition-owner" } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(true);
        });
        expect(await db.accountEncryptionTransition.findUnique({ where: { id: transition.id },
            select: { activeAccountId: true, status: true } })).toEqual({ activeAccountId: "transition-owner", status: "preparing" });
    });

    it("previews a pending private upload as unsafe for upstream revoke", async () => {
        await createAccount("upload-owner");
        await db.uploadedFile.create({ data: {
            accountId: "upload-owner", path: "pending-upload", reuseKey: "artifact-blob-writing-v1:pending-upload",
        } });
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "upload-owner" } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(true);
        });
        expect(await db.uploadedFile.count({ where: { accountId: "upload-owner" } })).toBe(1);
    });

    it("returns the owned provider target that blocks cleanup", async () => {
        const account = await createAccount("provider-owner");
        const machine = await db.machine.create({ data: { id: "controller", accountId: account.id, metadata: "{}" } });
        const source = await db.projectSource.create({ data: {
            createdByAccountId: account.id, owner: { kind: 'account', accountId: account.id }, name: "Deploy", audience: [], attachments: [],
        } });
        const artifact = await db.artifact.create({ data: { id: "definition", accountId: account.id, header: new Uint8Array(),
            body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        const content = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.id, createdByAccountId: account.id, controllerMachineId: machine.id, protection: "production",
            purpose: "standard", deployerMode: "managers", ...content,
        } });
        const target = await db.deploymentTargetLink.create({ data: {
            environmentId: environment.id, createdByAccountId: account.id, role: "runtime", sourceKind: "plugin",
            pluginId: "happier.deploy.vercel", contributionLocalId: "runtime", targetKind: "vercel", state: "deployed", ...content,
        } });
        const disconnect = vi.fn();
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": account.id } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(true);
        });
        expect(await erase(account.id, disconnect)).toEqual({ statusCode: 409, body: {
            error: "account_erasure_deployment_cleanup_required", blocker: {
                reason: "provider_resource", environmentId: environment.id, targetLinkId: target.id, targetKind: "vercel",
            },
        } });
        expect(disconnect).not.toHaveBeenCalled();
    });

    it("previews only the signed-in Account's shared Environments and counts each active reader once", async () => {
        for (const id of ["impact-owner", "impact-reader", "impact-disabled", "foreign-owner"]) await createAccount(id);
        await db.account.update({ where: { id: "impact-disabled" }, data: { status: "disabled" } });
        const addEnvironment = async (id: string, accountId: string, audienceIds: string[], deletedAt?: Date) => {
            await db.machine.create({ data: { id, accountId, metadata: "{}" } });
            await db.artifact.create({ data: { id, accountId, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array() } });
            await db.projectSource.create({ data: { id, createdByAccountId: accountId, name: id, attachments: [],
                owner: { kind: 'account', accountId }, audience: audienceIds.map(accountId => ({ level: "view", principal: { kind: "account", accountId } })) } });
            await db.deploymentEnvironment.create({ data: { id, projectSourceId: id, createdByAccountId: accountId,
                controllerMachineId: id, protection: "production", purpose: "standard", deployerMode: "members",
                contentArtifactId: id, contentHeaderVersion: 1, contentBodyVersion: 1, deletedAt } });
        };
        await addEnvironment("shared", "impact-owner", ["impact-owner", "impact-disabled", "impact-reader"]);
        await addEnvironment("private", "impact-owner", []);
        await addEnvironment("removed", "impact-owner", ["impact-reader"], new Date());
        await addEnvironment("foreign", "foreign-owner", ["impact-owner"]);
        const disconnect = vi.fn();
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", disconnect);
            registerAccountErasureRoute(app);
        }, async app => {
            const response = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "impact-owner" } });
            expect(response.statusCode, response.body).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(response.json())).toEqual({ sharedEnvironments: [{ environmentId: "shared", contentArtifactId: "shared",
                contentHeaderVersion: 1, contentBodyVersion: 1, memberCount: 1 }], managedResources: [], erasureBlocked: false });
        });
        expect(disconnect).not.toHaveBeenCalled();
        expect(await db.account.findUnique({ where: { id: "impact-owner" }, select: { status: true } })).toEqual({ status: "active" });
    });

    it("rejects malformed confirmation before deleting the Account or disconnecting sockets", async () => {
        await createAccount("malformed");
        const disconnect = vi.fn();

        expect(await erase("malformed", disconnect, "NO")).toEqual({ statusCode: 400, body: { error: "invalid_request" } });
        expect(await db.account.findUnique({ where: { id: "malformed" } })).not.toBeNull();
        expect(disconnect).not.toHaveBeenCalled();
    });

    it("does not disclose managed-resource preview to an API token", async () => {
        await createAccount("preview-owner");
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const response = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "preview-owner", "x-test-auth-token-kind": "api_token" } });
            expect(response.statusCode).toBe(403);
        });
    });
});
