import { injectJson } from "@/testkit/injectJson";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERASURE_HTTP_PATH_V1, ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1, AccountErasureErrorV1Schema } from "@happier-dev/protocol/auth/accountErasure";
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
    AccountErasurePreviewResponseV1Schema } from "@happier-dev/protocol/auth/accountErasureReview";
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from "@happier-dev/protocol/artifacts/deploymentArtifactKindsV1";

import { auth } from "@/app/auth/auth";
import type { Socket } from "socket.io";
import { createFakeSocket } from "@/app/api/testkit/socketHarness";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { startRetentionWorker } from "@/app/retention/runtime/startRetentionWorker";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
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

    it("reviews a store whose finished period can still renew, and no store that ended", async () => {
        await createAccount("store-subscriber");
        vi.stubEnv("REVENUECAT_SECRET_KEY", "rc-test-secret");
        const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
        const period = { purchase_date: daysAgo(31), store: "app_store", is_sandbox: false, refunded_at: null as string | null,
            expires_date: daysAgo(1), grace_period_expires_date: null, unsubscribe_detected_at: null as string | null };
        let subscriptions: Record<string, unknown> = {};
        const fetchImpl: typeof fetch = async () => Response.json({ subscriber: {
            entitlements: {}, non_subscriptions: {}, subscriptions } });
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => undefined);
            registerAccountErasureRoute(app, { fetchImpl });
        }, async app => {
            const headers = { "x-test-user-id": "store-subscriber" };
            const reviewed = async (next: Record<string, unknown>) => {
                subscriptions = next;
                const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, headers });
                return AccountErasurePreviewResponseV1Schema.parse(preview.json()).storeCancellations?.map(({ store }) => store);
            };
            expect(await reviewed({ plus: { ...period, unsubscribe_detected_at: daysAgo(3) } })).toBeUndefined();
            expect(await reviewed({ plus: { ...period, refunded_at: daysAgo(3) } })).toBeUndefined();
            expect(await reviewed({ plus: { ...period, is_sandbox: true } })).toBeUndefined();
            // The plan left for a higher one is over; the higher one was cancelled.
            expect(await reviewed({ plus: { ...period, expires_date: daysAgo(9) },
                pro: { ...period, unsubscribe_detected_at: daysAgo(3) } })).toBeUndefined();
            expect(await reviewed({ plus: { ...period, grace_period_expires_date: daysAgo(-2) } })).toEqual(["app_store"]);
            expect(await reviewed({ plus: period })).toEqual(["app_store"]);
            const first = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1, headers, payload: { confirmation: "DELETE" } });
            expect(first.statusCode).toBe(409);
            const confirmed = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1, headers,
                payload: { confirmation: "DELETE", storeCancellationAcknowledged: true } });
            expect(confirmed.statusCode).toBe(200);
        });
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

    async function createAccount(id: string, homeRole: "member" | "owner" = "member") {
        return db.account.create({ data: { id, publicKey: null, encryptionMode: "plain", homeRole } });
    }

    async function erase(accountId: string, confirmation = "DELETE") {
        let result: { statusCode: number; body: unknown } | undefined;
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", (id: string) => eventRouter.disconnectAccountSockets(id));
            registerAccountErasureRoute(app);
        }, async app => {
            const response = await app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                headers: { "x-test-user-id": accountId }, payload: { confirmation } });
            result = { statusCode: response.statusCode, body: response.json() };
        });
        return result;
    }

    async function withAccountSocket(accountId: string, run: (disconnect: ReturnType<typeof vi.fn>) => Promise<void>) {
        const disconnect = vi.fn();
        const socket = Object.assign(createFakeSocket(), { disconnect });
        const connection: ClientConnection = { connectionType: "user-scoped", userId: accountId, socket: socket as unknown as Socket };
        eventRouter.addConnection(accountId, connection);
        try {
            await run(disconnect);
        } finally {
            eventRouter.removeConnection(accountId, connection);
        }
    }

    it("deletes only the authenticated Account and evicts its sockets once", async () => {
        await createAccount("erased");
        await createAccount("survivor");

        await withAccountSocket("erased", async disconnect => {
            expect(await erase("erased"))
                .toEqual({ statusCode: 200, body: { status: "deleted", unconfirmedExternalSteps: [] } });
            expect(disconnect).toHaveBeenCalledExactlyOnceWith(true);
        });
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
        await withAccountSocket("blob-owner", async disconnect => {
            await withAuthenticatedTestApp(app => {
                app.decorate("disconnectAccountSockets", (id: string) => eventRouter.disconnectAccountSockets(id));
                registerAccountErasureRoute(app);
            }, async app => {
                const request = () => app.inject({ method: "POST", url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                    headers: { authorization: `Bearer ${token}` }, payload: { confirmation: "DELETE" } });
                const first = await request();
                expect(first.statusCode, first.body).toBe(200);
                expect(first.json()).toEqual({ status: "disabled_pending_completion" });
                expect(disconnect).toHaveBeenCalledExactlyOnceWith(true);
                expect((await request()).statusCode).toBe(401);
            }, { authentication: "real" });
        });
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

        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "last-owner" } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(true);
        });

        await withAccountSocket("last-owner", async disconnect => {
            expect(await erase("last-owner")).toEqual({
                statusCode: 409, body: { error: "home_owner_transfer_required" },
            });
            expect(disconnect).not.toHaveBeenCalled();
        });
        expect(await db.account.findUnique({ where: { id: "last-owner" } })).not.toBeNull();
    });

    it("lets an unfinished private upload not hold the deletion back", async () => {
        await createAccount("upload-owner");
        await db.uploadedFile.create({ data: {
            accountId: "upload-owner", path: "pending-upload", reuseKey: "artifact-blob-writing-v1:pending-upload",
        } });
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "upload-owner" } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json()).erasureBlocked).toBe(false);
        });
        expect(await db.uploadedFile.count({ where: { accountId: "upload-owner" } })).toBe(1);
    });

    it("previews what stays at a platform and deletes the Account anyway", async () => {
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
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: environment.id, createdByAccountId: account.id, role: "runtime", sourceKind: "plugin",
            pluginId: "happier.deploy.vercel", contributionLocalId: "runtime", targetKind: "vercel", state: "deployed", ...content,
        } });
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": account.id } });
            expect(preview.statusCode).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(preview.json())).toMatchObject({ erasureBlocked: false,
                remainingDeployments: [{ environmentId: environment.id, targetLinkId: link.id, targetKind: "vercel", place: "platform",
                    projectName: "Deploy", environmentContent: content, targetContent: content }] });
        });
        await withAccountSocket(account.id, async disconnect => {
            expect(await erase(account.id)).toEqual({ statusCode: 200, body: {
                status: "deleted", unconfirmedExternalSteps: [], deploymentsMayRemain: true,
            } });
            expect(disconnect).toHaveBeenCalledExactlyOnceWith(true);
        });
        expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull();
    });

    it("previews only the signed-in Account's shared Environments and counts each active reader once", async () => {
        for (const id of ["impact-owner", "impact-reader", "impact-link-reader", "impact-disabled", "foreign-owner"]) await createAccount(id);
        await db.account.update({ where: { id: "impact-disabled" }, data: { status: "disabled" } });
        await db.account.update({ where: { id: "impact-reader" }, data: { name: "Ada Reader" } });
        await db.account.update({ where: { id: "impact-link-reader" }, data: { name: "Bea Reader" } });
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
        await addEnvironment("link-only", "impact-owner", []);
        for (const environmentId of ["shared", "link-only"]) {
            const id = `${environmentId}-link`;
            const accountIds = environmentId === "shared" ? ["impact-reader", "impact-link-reader"] : ["impact-link-reader"];
            await db.artifact.create({ data: { id, accountId: "impact-owner", kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                grants: { create: accountIds.map(accountId => ({ principalKind: "account", accountId, accessLevel: "view" })) } } });
            await db.deploymentTargetLink.create({ data: { id, environmentId, createdByAccountId: "impact-owner",
                role: "runtime", sourceKind: "plugin", pluginId: "happier.deploy.vercel", contributionLocalId: "runtime",
                targetKind: "vercel", state: "deployed", contentArtifactId: id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        }
        await addEnvironment("removed", "impact-owner", ["impact-reader"], new Date());
        await addEnvironment("foreign", "foreign-owner", ["impact-owner"]);
        await addEnvironment("shared-secondary", "impact-owner", ["impact-reader"]);
        const team = await db.team.create({ data: { name: "Continuing Team", memberships: { create: [
            { accountId: "foreign-owner", role: "owner" }, { accountId: "impact-owner", role: "admin" },
        ] } } });
        await addEnvironment("team-shared", "foreign-owner", ["impact-reader"]);
        await db.projectSource.update({ where: { id: "team-shared" }, data: { owner: { kind: "team", teamId: team.id } } });
        await db.deploymentEnvironment.update({ where: { id: "team-shared" }, data: { createdByAccountId: "impact-owner" } });

        const disconnect = vi.fn();
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", disconnect);
            registerAccountErasureRoute(app);
        }, async app => {
            const response = await app.inject({ method: "GET", url: ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
                headers: { "x-test-user-id": "impact-owner" } });
            expect(response.statusCode, response.body).toBe(200);
            expect(AccountErasurePreviewResponseV1Schema.parse(response.json()).sharedEnvironments).toEqual([
                { environmentId: "link-only", contentArtifactId: "link-only", contentHeaderVersion: 1, contentBodyVersion: 1, memberCount: 1 },
                { environmentId: "shared", contentArtifactId: "shared", contentHeaderVersion: 1, contentBodyVersion: 1, memberCount: 2 },
                { environmentId: "shared-secondary", contentArtifactId: "shared-secondary", contentHeaderVersion: 1, contentBodyVersion: 1, memberCount: 1 },
            ]);
            const detailed = await app.inject({ method: "GET",
                url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?detail=shared-environments-v1`,
                headers: { "x-test-user-id": "impact-owner" } });
            expect(detailed.statusCode, detailed.body).toBe(200);
            expect(detailed.json()).toMatchObject({ sharedEnvironments: [
                { environmentId: "link-only", projectName: "link-only", memberNames: ["Bea Reader"], memberCount: 1 },
                { environmentId: "shared", projectName: "shared", memberNames: ["Ada Reader", "Bea Reader"], memberCount: 2 },
                { environmentId: "shared-secondary", projectName: "shared-secondary", memberNames: ["Ada Reader"], memberCount: 1 },
            ], sharedEnvironmentsUnavailable: false });
        });
        expect(disconnect).not.toHaveBeenCalled();
        expect(await db.account.findUnique({ where: { id: "impact-owner" }, select: { status: true } })).toEqual({ status: "active" });
    });

    it("discloses a live Team Environment losing the departing Account's computer only to opted-in preview readers", async () => {
        const departing = await createAccount("team-computer-owner");
        const survivor = await createAccount("team-owner");
        const computer = await db.machine.create({ data: { id: "team-computer", accountId: departing.id, metadata: "{}" } });
        const team = await db.team.create({ data: { name: "Team", memberships: { create: [
            { accountId: survivor.id, role: "owner" }, { accountId: departing.id, role: "admin" },
        ] } } });
        const source = await db.projectSource.create({ data: {
            id: "team-source", createdByAccountId: survivor.id, name: "Docs", attachments: [],
            owner: { kind: "team", teamId: team.id }, audience: [],
        } });
        const artifact = await db.artifact.create({ data: { id: "team-environment-content", accountId: survivor.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        const content = { contentArtifactId: artifact.id, contentHeaderVersion: 3, contentBodyVersion: 2 };
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.id, createdByAccountId: survivor.id, controllerMachineId: computer.id,
            protection: "production", purpose: "standard", deployerMode: "members", ...content,
        } });

        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = async (query: string) => {
                const response = await app.inject({ method: "GET", url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}${query}`,
                    headers: { "x-test-user-id": departing.id } });
                expect(response.statusCode, response.body).toBe(200);
                return AccountErasurePreviewResponseV1Schema.parse(response.json());
            };
            const v1 = "?detail=shared-environments-v1";
            expect(await preview("")).not.toHaveProperty("teamEnvironmentsLosingOwnComputer");
            expect(await preview(v1)).not.toHaveProperty("teamEnvironmentsLosingOwnComputer");
            expect(await preview(`${v1}&teamComputerLoss=v1`)).toMatchObject({
                sharedEnvironmentsUnavailable: false,
                erasureBlocked: false,
                teamEnvironmentsLosingOwnComputer: [
                    { environmentId: environment.id, projectName: source.name, environmentContent: content },
                ],
            });
            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: departing.id } } });
            expect(await preview(`${v1}&teamComputerLoss=v1`)).toMatchObject({
                erasureBlocked: false,
                teamEnvironmentsLosingOwnComputer: [
                    { environmentId: environment.id, projectName: "", environmentContent: null },
                ],
            });
        });
    });

    it("returns named Team content loss in the opted-in deletion review", async () => {
        const departing = await createAccount("content-owner");
        const survivor = await createAccount("team-content-owner");
        const team = await db.team.create({ data: { name: "Team", memberships: { create: [
            { accountId: survivor.id, role: "owner" }, { accountId: departing.id, role: "admin" },
        ] } } });
        const source = await db.projectSource.create({ data: {
            createdByAccountId: survivor.id, name: "Documentation", audience: [], attachments: [],
            owner: { kind: "team", teamId: team.id },
        } });
        const artifact = await db.artifact.create({ data: { id: "team-environment-content", accountId: departing.id,
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: new Uint8Array([1]), body: new Uint8Array([2]), dataEncryptionKey: new Uint8Array([3]),
            headerVersion: 1, bodyVersion: 1 } });
        const environmentContent = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.id, createdByAccountId: survivor.id,
            protection: "production", purpose: "standard", deployerMode: "members", ...environmentContent,
        } });
        await withAuthenticatedTestApp(app => registerAccountErasureRoute(app), async app => {
            const preview = async (version: string) => {
                const response = await app.inject({ method: "GET",
                    url: `${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?detail=shared-environments-v1${version}`,
                    headers: { "x-test-user-id": departing.id } });
                expect(response.statusCode, response.body).toBe(200);
                return AccountErasurePreviewResponseV1Schema.parse(response.json());
            };
            expect(await preview("")).not.toHaveProperty("teamEnvironmentsLosingContent");
            expect(await preview("&teamContentLoss=v1")).toMatchObject({
                erasureBlocked: false,
                teamEnvironmentsLosingContent: [{ environmentId: environment.id, projectName: source.name, environmentContent, environmentRemoved: true }],
            });
        });
        expect(await db.artifact.findUnique({ where: { id: artifact.id } })).not.toBeNull();
    });

    it("rejects malformed confirmation before deleting the Account or disconnecting sockets", async () => {
        await createAccount("malformed");
        await withAccountSocket("malformed", async disconnect => {
            expect(await erase("malformed", "NO")).toEqual({ statusCode: 400, body: { error: "invalid_request" } });
            expect(disconnect).not.toHaveBeenCalled();
        });
        expect(await db.account.findUnique({ where: { id: "malformed" } })).not.toBeNull();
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
