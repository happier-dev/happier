import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccountProfileSchema } from "@happier-dev/protocol/account/profile";
import { accountUsageRoutePaths } from "./account/accountUsageRoutePaths";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../testkit/sqliteFastify";
import { registerSessionLeavingRoutes } from "./session/registerSessionLeavingRoutes";
import { registerAccountProfileRoute } from "./account/registerAccountProfileRoute";
import {
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
} from "./connect/qualifiedConnectedAccounts/identity";
import { registerAccountUsageRoutes } from "./account/registerAccountUsageRoutes";
import { kvRoutes } from "./kv/kvRoutes";
import { feedRoutes } from "./feed/feedRoutes";
import { applyUserKvMutationsInTx, kvMutate } from "@/app/kv/kvMutate";
import * as machineSerialization from "@/app/machines/machineSerialization";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("W79 Network Wire & Semantic Over-Fetch (server)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w79-wire-server-",
            initAuth: true,
            sqliteConnectionLimit: 2,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.userFeedItem.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("F1: GET /v2/sessions/leaving?projection=ids returns only { id, leavesAt } and eliminates >95% of wire bytes while default full remains compatible", async () => {
        const nowMs = Date.now();
        const dayMs = 86_400_000;
        process.env.HAPPIER_SERVER_RETENTION__ENABLED = "true";
        process.env.HAPPIER_SERVER_RETENTION__DRY_RUN = "false";
        process.env.HAPPIER_SERVER_RETENTION__STARTS_AT = new Date(nowMs + dayMs).toISOString();
        process.env.HAPPIER_SERVER_RETENTION__SESSIONS__MODE = "remove_cloud_copy";
        process.env.HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS = "60";
        process.env.HAPPIER_SERVER_RETENTION__NOTICE_DAYS = "30";

        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const oldAt = new Date(nowMs - 62 * dayMs);
        const heavyMetadata = JSON.stringify({ path: "/workspace/monorepo", summary: "x".repeat(4000) });
        const heavyAgentState = JSON.stringify({ state: "idle", payload: "y".repeat(2000) });
        for (let i = 0; i < 20; i++) {
            await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `leaving-tag-${i}`,
                    metadata: heavyMetadata,
                    metadataVersion: 1,
                    agentState: heavyAgentState,
                    agentStateVersion: 1,
                    currentStorageState: "hosted",
                    active: false,
                    lastActiveAt: oldAt,
                    updatedAt: oldAt,
                    createdAt: oldAt,
                },
            });
        }

        await withAuthenticatedTestApp(app => registerSessionLeavingRoutes(app), async app => {
            const fullRes = await app.inject({
                method: "GET",
                url: "/v2/sessions/leaving?limit=200",
                headers: { "x-test-user-id": account.id },
            });
            expect(fullRes.statusCode).toBe(200);
            const fullBytes = Buffer.byteLength(fullRes.body, "utf8");
            const fullJson = fullRes.json();
            expect(fullJson.sessions).toHaveLength(20);
            expect(fullJson.sessions[0]).toHaveProperty("metadata");

            const idsRes = await app.inject({
                method: "GET",
                url: "/v2/sessions/leaving?limit=200&projection=ids",
                headers: { "x-test-user-id": account.id },
            });
            expect(idsRes.statusCode).toBe(200);
            const idsBytes = Buffer.byteLength(idsRes.body, "utf8");
            const idsJson = idsRes.json();
            console.log(`[W79-METRIC] F1 leaving(20 sessions): full=${fullBytes}B ids=${idsBytes}B saved=${((1 - idsBytes / fullBytes) * 100).toFixed(1)}%`);
            expect(idsJson.count).toBe(fullJson.count);
            expect(idsJson.newestLeavesAt).toBe(fullJson.newestLeavesAt);
            expect(idsJson.sessions).toHaveLength(20);
            expect(Object.keys(idsJson.sessions[0]).sort()).toEqual(["archivedAt", "id", "leavesAt"]);
            expect(idsBytes).toBeLessThan(fullBytes * 0.05);
        });
    });

    it("F2: GET /v1/account/profile with connected-accounts-v1 Accept projection omits linkedProviders/legacy connectedServices arrays and parses with AccountProfileSchema", async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                name: "Alex Example",
                username: "alexexample",
                encryptionMode: "e2ee",
                avatar: { path: "avatars/alex.png", width: 512, height: 512, thumbhash: "abcdef1234567890" },
            },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "gh-123",
                providerLogin: "alexexample",
                profile: { login: "alexexample", name: "Alex Example", avatar_url: "https://example.test/avatar.png", bio: "z".repeat(1500) },
                showOnProfile: true,
            },
        });
        const connectedService = { pluginId: "happier.codex", localId: "openai-codex" } as const;
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                vendor: "openai-codex",
                servicePluginId: connectedService.pluginId,
                serviceLocalId: connectedService.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(connectedService),
                connectedAccountId: "work",
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest({ service: connectedService, accountId: "work" }),
                authenticationModeId: "oauth",
                profileId: "work",
                token: Buffer.from("encrypted-token-payload"),
                metadata: {
                    kind: "oauth",
                    providerEmail: "alex@example.test",
                    providerAccountId: "acct_123456",
                    expiresAt: Date.now() + 3_600_000,
                },
            },
        });

        await withAuthenticatedTestApp(app => registerAccountProfileRoute(app), async app => {
            const fullRes = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(fullRes.statusCode).toBe(200);
            const fullBytes = Buffer.byteLength(fullRes.body, "utf8");
            const fullJson = fullRes.json();

            const narrowRes = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: {
                    "x-test-user-id": account.id,
                    accept: "application/json;happier-account-profile-projection=connected-accounts-v1",
                },
            });
            expect(narrowRes.statusCode).toBe(200);
            const narrowBytes = Buffer.byteLength(narrowRes.body, "utf8");
            const narrowJson = narrowRes.json();
            console.log(`[W79-METRIC] F2 profile(connected-accounts-v1): full=${fullBytes}B narrow=${narrowBytes}B saved=${((1 - narrowBytes / fullBytes) * 100).toFixed(1)}%`);

            expect(narrowJson).not.toHaveProperty("linkedProviders");
            expect(narrowJson).not.toHaveProperty("linkedIdentityManagementV1");
            expect(narrowJson).not.toHaveProperty("connectedServices");
            expect(narrowJson).not.toHaveProperty("connectedServicesV2");
            expect(narrowJson).not.toHaveProperty("connectedServiceCredentialRevisionsV1");
            expect(narrowJson).not.toHaveProperty("avatar");
            expect(narrowJson.id).toBe(account.id);
            expect(narrowJson.connectedAccountsV4).toEqual(fullJson.connectedAccountsV4);
            expect(narrowJson.connectedAccountGroupsV4).toEqual(fullJson.connectedAccountGroupsV4);
            expect(AccountProfileSchema.parse(narrowJson).connectedAccountsV4).toEqual(fullJson.connectedAccountsV4);
            expect(narrowBytes).toBeLessThan(fullBytes * 0.65);

            // Also measure F3 (?projection=self) wire savings on the exact same account
            const selfRes = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: { "x-test-user-id": account.id },
            });
            expect(selfRes.statusCode).toBe(200);
            const selfBytes = Buffer.byteLength(selfRes.body, "utf8");
            console.log(`[W79-METRIC] F3 profile(self): full=${fullBytes}B self=${selfBytes}B saved=${((1 - selfBytes / fullBytes) * 100).toFixed(1)}%`);
            expect(selfRes.json().id).toBe(account.id);
            expect(selfBytes).toBeLessThan(fullBytes * 0.15);
        });
    });

    it("F6: GET /v2/usage/prices emits ETag and returns 304 Not Modified (0 bytes) on matching If-None-Match", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
            const first = await app.inject({
                method: "GET",
                url: accountUsageRoutePaths.prices,
                headers: { "x-test-user-id": account.id },
            });
            expect(first.statusCode).toBe(200);
            expect(first.headers["cache-control"]).toBe("private, no-cache");
            const fullBytes = Buffer.byteLength(first.body, "utf8");
            const etag = first.headers.etag;
            expect(typeof etag).toBe("string");

            const conditional = await app.inject({
                method: "GET",
                url: accountUsageRoutePaths.prices,
                headers: { "x-test-user-id": account.id, "if-none-match": String(etag) },
            });
            const notModBytes = Buffer.byteLength(conditional.body, "utf8");
            console.log(`[W79-METRIC] F6 usage/prices: full=${fullBytes}B notModified=${notModBytes}B`);
            expect(conditional.statusCode).toBe(304);
            expect(conditional.headers["cache-control"]).toBe("private, no-cache");
            expect(notModBytes).toBe(0);
        });
    });

    it("F7: GET /v1/kv/:key and GET /v1/kv emit ETag, return 304 on matching If-None-Match, and invalidate on version bump", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const payloadB64 = Buffer.from("k".repeat(4096)).toString("base64");
        await kvMutate({ uid: account.id }, [{ key: "pref.large", value: payloadB64, version: -1 }]);

        await withAuthenticatedTestApp(app => kvRoutes(app), async app => {
            const get1 = await app.inject({ method: "GET", url: "/v1/kv/pref.large", headers: { "x-test-user-id": account.id } });
            expect(get1.statusCode).toBe(200);
            expect(get1.headers["cache-control"]).toBe("private, no-cache");
            const getBytes = Buffer.byteLength(get1.body, "utf8");
            const getEtag = get1.headers.etag;
            expect(typeof getEtag).toBe("string");

            const get304 = await app.inject({ method: "GET", url: "/v1/kv/pref.large", headers: { "x-test-user-id": account.id, "if-none-match": String(getEtag) } });
            expect(get304.statusCode).toBe(304);
            expect(get304.headers["cache-control"]).toBe("private, no-cache");
            expect(Buffer.byteLength(get304.body, "utf8")).toBe(0);

            const list1 = await app.inject({ method: "GET", url: "/v1/kv?prefix=pref.", headers: { "x-test-user-id": account.id } });
            expect(list1.statusCode).toBe(200);
            expect(list1.headers["cache-control"]).toBe("private, no-cache");
            const listBytes = Buffer.byteLength(list1.body, "utf8");
            const listEtag = list1.headers.etag;
            expect(typeof listEtag).toBe("string");

            const list304 = await app.inject({ method: "GET", url: "/v1/kv?prefix=pref.", headers: { "x-test-user-id": account.id, "if-none-match": String(listEtag) } });
            expect(list304.statusCode).toBe(304);
            expect(list304.headers["cache-control"]).toBe("private, no-cache");
            expect(Buffer.byteLength(list304.body, "utf8")).toBe(0);
            console.log(`[W79-METRIC] F7 kv: get=${getBytes}B->0B list=${listBytes}B->0B`);

            // Version bump invalidates both ETags
            await kvMutate({ uid: account.id }, [{ key: "pref.large", value: Buffer.from("updated").toString("base64"), version: 0 }]);
            const getAfter = await app.inject({ method: "GET", url: "/v1/kv/pref.large", headers: { "x-test-user-id": account.id, "if-none-match": String(getEtag) } });
            expect(getAfter.statusCode).toBe(200);
            expect(getAfter.headers["cache-control"]).toBe("private, no-cache");
            expect(getAfter.headers.etag).not.toBe(getEtag);
        });
    });

    it("F7b: GET /v1/kv/:key and GET /v1/kv bind ETag to caller accountId so identical (key, version) across two Accounts never returns cross-account 304", async () => {
        const accountA = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const accountB = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const valA = Buffer.from("account-a-secret-value").toString("base64");
        const valB = Buffer.from("account-b-different-value").toString("base64");
        await kvMutate({ uid: accountA.id }, [{ key: "pref.shared", value: valA, version: -1 }]);
        await kvMutate({ uid: accountB.id }, [{ key: "pref.shared", value: valB, version: -1 }]);

        await withAuthenticatedTestApp(app => kvRoutes(app), async app => {
            const getA = await app.inject({ method: "GET", url: "/v1/kv/pref.shared", headers: { "x-test-user-id": accountA.id } });
            expect(getA.statusCode).toBe(200);
            expect(getA.headers["cache-control"]).toBe("private, no-cache");
            const etagA = String(getA.headers.etag ?? "");
            expect(etagA).toMatch(/^"[a-f0-9]{64}"$/);

            const listA = await app.inject({ method: "GET", url: "/v1/kv?prefix=pref.", headers: { "x-test-user-id": accountA.id } });
            expect(listA.statusCode).toBe(200);
            expect(listA.headers["cache-control"]).toBe("private, no-cache");
            const listEtagA = String(listA.headers.etag ?? "");
            expect(listEtagA).toMatch(/^"[a-f0-9]{64}"$/);

            // Account B sending Account A's ETag for same (key, version) MUST receive 200 with Account B's own value, NEVER 304
            const getBWithA = await app.inject({
                method: "GET",
                url: "/v1/kv/pref.shared",
                headers: { "x-test-user-id": accountB.id, "if-none-match": etagA },
            });
            expect(getBWithA.statusCode).toBe(200);
            expect(getBWithA.headers["cache-control"]).toBe("private, no-cache");
            expect(getBWithA.headers.etag).not.toBe(etagA);
            expect((getBWithA.json() as { value: string }).value).toBe(valB);

            const listBWithA = await app.inject({
                method: "GET",
                url: "/v1/kv?prefix=pref.",
                headers: { "x-test-user-id": accountB.id, "if-none-match": listEtagA },
            });
            expect(listBWithA.statusCode).toBe(200);
            expect(listBWithA.headers["cache-control"]).toBe("private, no-cache");
            expect(listBWithA.headers.etag).not.toBe(listEtagA);
            expect((listBWithA.json() as { items: Array<{ value: string }> }).items[0]?.value).toBe(valB);

            // Same-Account replay still hits 304 with Cache-Control: private, no-cache
            const getB304 = await app.inject({
                method: "GET",
                url: "/v1/kv/pref.shared",
                headers: { "x-test-user-id": accountB.id, "if-none-match": String(getBWithA.headers.etag) },
            });
            expect(getB304.statusCode).toBe(304);
            expect(getB304.headers["cache-control"]).toBe("private, no-cache");
            expect(Buffer.byteLength(getB304.body, "utf8")).toBe(0);

            const listB304 = await app.inject({
                method: "GET",
                url: "/v1/kv?prefix=pref.",
                headers: { "x-test-user-id": accountB.id, "if-none-match": String(listBWithA.headers.etag) },
            });
            expect(listB304.statusCode).toBe(304);
            expect(listB304.headers["cache-control"]).toBe("private, no-cache");
            expect(Buffer.byteLength(listB304.body, "utf8")).toBe(0);
        });
    });

    it("F8: applyUserKvMutationsInTx selects only { key, version } on happy-path writes (0 value bytes read) and still returns value on version-mismatch", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const initialValue = Buffer.from("v".repeat(8192)).toString("base64");
        await kvMutate({ uid: account.id }, [{ key: "bench.blob", value: initialValue, version: -1 }]);

        const recordedSelects: unknown[] = [];
        const res = await inTx(async (tx) => {
            const origFindMany = tx.userKVStore.findMany.bind(tx.userKVStore);
            tx.userKVStore.findMany = ((args: any) => {
                recordedSelects.push(args?.select ?? null);
                return origFindMany(args);
            }) as typeof tx.userKVStore.findMany;
            return await applyUserKvMutationsInTx(tx, { uid: account.id }, [
                { key: "bench.blob", value: Buffer.from("next").toString("base64"), version: 0 },
            ]);
        });
        expect(res.success).toBe(true);
        console.log(`[W79-METRIC] F8 kvMutate happy-path select:`, JSON.stringify(recordedSelects));
        expect(recordedSelects).toHaveLength(1);
        expect(recordedSelects[0]).toEqual({ key: true, version: true });

        // Mismatch path still returns current value
        const conflict = await kvMutate({ uid: account.id }, [{ key: "bench.blob", value: Buffer.from("stale").toString("base64"), version: 0 }]);
        expect(conflict.success).toBe(false);
        expect(conflict.errors?.[0]?.version).toBe(1);
        expect(conflict.errors?.[0]?.value).toBe(Buffer.from("next").toString("base64"));
    });

    it("F12: GET /v1/feed supports ETag/304, MACHINE_SERIALIZATION_ROW_SELECT narrows machine queries, and readCommittedSessionMessage narrows sessionTurn select", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        await db.userFeedItem.create({
            data: {
                userId: account.id,
                counter: 1n,
                body: { kind: "text", text: "hello ".repeat(400) },
                repeatKey: null,
            },
        });
        await withAuthenticatedTestApp(app => feedRoutes(app), async app => {
            const r1 = await app.inject({ method: "GET", url: "/v1/feed", headers: { "x-test-user-id": account.id } });
            expect(r1.statusCode).toBe(200);
            const fullBytes = Buffer.byteLength(r1.body, "utf8");
            const etag = r1.headers.etag;
            expect(typeof etag).toBe("string");

            const r304 = await app.inject({ method: "GET", url: "/v1/feed", headers: { "x-test-user-id": account.id, "if-none-match": String(etag) } });
            expect(r304.statusCode).toBe(304);
            expect(Buffer.byteLength(r304.body, "utf8")).toBe(0);
            console.log(`[W79-METRIC] F12 feed: full=${fullBytes}B notModified=0B`);
        });

        const select = (machineSerialization as Record<string, unknown>).MACHINE_SERIALIZATION_ROW_SELECT as Record<string, unknown> | undefined;
        expect(select).toBeDefined();
        expect(select).not.toHaveProperty("installationDataEncryptionKey");
        expect(select).not.toHaveProperty("installationXWingPublicKey");
        expect(select).not.toHaveProperty("installationBinding");
        expect(select).not.toHaveProperty("presenceTransitions");

        const readCommittedSrc = readFileSync(resolve(process.cwd(), "sources/app/session/messages/readCommittedSessionMessage.ts"), "utf8");
        expect(readCommittedSrc).toMatch(/tx\.sessionTurn\.findUnique\(\{[\s\S]*?select:/);
    });
});
