import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
} from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../testkit/sqliteFastify";
import { registerDiscussionRoutes } from "./discussions/registerDiscussionRoutes";
import { registerAuthoringMemoryRoutes } from "./account/registerAuthoringMemoryRoutes";
import { registerProfileRowsRoutes } from "./account/registerProfileRowsRoutes";
import { registerPluginAccountSettingsRoutes } from "./account/registerPluginAccountSettingsRoutes";
import { registerPluginAccountStorageRoutes } from "./account/registerPluginAccountStorageRoutes";
import { sessionPendingRoutes } from "./session/pendingRoutes";
import { registerSessionMessageRoutes } from "./session/registerSessionMessageRoutes";

describe("W83 Network Wire Compression & Conditional 304 P7 (server)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w83-wire-p7-server-",
            initAuth: true,
            sqliteConnectionLimit: 2,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
        process.env.HAPPIER_FEATURE_SESSIONS__ENABLED = "1";
        process.env.HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED = "1";
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionPendingMessage.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussionParticipant.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("F3: GET /v1/discussions, /attention, /:id, and /:id/messages emit ETag, return 304 (0 B) on match, and invalidate on new post", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const headers = { "x-test-user-id": account.id };

        await withAuthenticatedTestApp(app => registerDiscussionRoutes(app), async app => {
            const created = await app.inject({
                method: "POST",
                url: "/v1/discussions",
                headers,
                payload: {
                    creationLocalId: `disc-${randomUUID()}`,
                    titleContent: { t: "plain", v: { v: 1, title: "Architecture Discussion" } },
                    firstMessage: {
                        localId: `msg-${randomUUID()}`,
                        content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Hello ".repeat(100) }] } },
                        mentionedAccountIds: [],
                    },
                },
            });
            expect(created.statusCode).toBe(200);
            const discussionId = created.json().discussion.id as string;

            for (const url of [
                "/v1/discussions?state=active",
                "/v1/discussions/attention",
                `/v1/discussions/${discussionId}`,
                `/v1/discussions/${discussionId}/messages`,
            ]) {
                const first = await app.inject({ method: "GET", url, headers });
                expect(first.statusCode).toBe(200);
                expect(typeof first.headers.etag).toBe("string");
                const second = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headers, "if-none-match": String(first.headers.etag) },
                });
                expect(second.statusCode).toBe(304);
                expect(Buffer.byteLength(second.body, "utf8")).toBe(0);
            }

            const listBefore = await app.inject({ method: "GET", url: "/v1/discussions?state=active", headers });
            const posted = await app.inject({
                method: "POST",
                url: `/v1/discussions/${discussionId}/messages`,
                headers,
                payload: {
                    localId: `msg-${randomUUID()}`,
                    content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Second message" }] } },
                    mentionedAccountIds: [],
                },
            });
            expect(posted.statusCode).toBe(200);

            const listAfter = await app.inject({
                method: "GET",
                url: "/v1/discussions?state=active",
                headers: { ...headers, "if-none-match": String(listBefore.headers.etag) },
            });
            expect(listAfter.statusCode).toBe(200);
            expect(listAfter.headers.etag).not.toBe(listBefore.headers.etag);
        });
    });

    it("F4: GET /v1/account/authoring-memory and /v1/account/authoring-memory/:key emit ETag and return 304 (0 B)", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const headers = { "x-test-user-id": account.id };

        await withAuthenticatedTestApp(app => registerAuthoringMemoryRoutes(app), async app => {
            const write = await app.inject({
                method: "POST",
                url: "/v1/account/authoring-memory/lastUsedProfile",
                headers,
                payload: { expectedRevision: "absent", content: { t: "plain", v: "profile-default" } },
            });
            expect(write.statusCode).toBe(200);

            for (const url of [
                "/v1/account/authoring-memory",
                "/v1/account/authoring-memory/lastUsedProfile",
            ]) {
                const first = await app.inject({ method: "GET", url, headers });
                expect(first.statusCode).toBe(200);
                expect(typeof first.headers.etag).toBe("string");
                const second = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headers, "if-none-match": String(first.headers.etag) },
                });
                expect(second.statusCode).toBe(304);
                expect(Buffer.byteLength(second.body, "utf8")).toBe(0);
            }
        });
    });

    it("F6 & F7: GET /v2/sessions/:id/pending and GET /v1/sessions/:id/messages emit ETag, return 304 (0 B), and invalidate on append", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `sess-${randomUUID()}`,
                metadata: JSON.stringify({ path: "/workspace" }),
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                currentStorageState: "hosted",
                active: true,
            },
            select: { id: true },
        });
        for (let i = 1; i <= 30; i++) {
            await db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: i,
                    localId: `local-${i}`,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: `Message ${i} ${"x".repeat(900)}` } } },
                },
            });
        }
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: `pend-${randomUUID()}`,
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "Pending ".repeat(80) } } },
                status: "queued",
                requestedAction: { kind: "send_message" },
                position: 1,
            },
        });
        const headers = { "x-test-user-id": account.id };

        await withAuthenticatedTestApp(app => {
            sessionPendingRoutes(app);
            registerSessionMessageRoutes(app);
        }, async app => {
            const pendingFirst = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?includeDiscarded=1`,
                headers,
            });
            expect(pendingFirst.statusCode).toBe(200);
            expect(typeof pendingFirst.headers.etag).toBe("string");
            const pending304 = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?includeDiscarded=1`,
                headers: { ...headers, "if-none-match": String(pendingFirst.headers.etag) },
            });
            expect(pending304.statusCode).toBe(304);
            expect(Buffer.byteLength(pending304.body, "utf8")).toBe(0);

            const msgFirst = await app.inject({
                method: "GET",
                url: `/v1/sessions/${session.id}/messages?scope=main`,
                headers,
            });
            expect(msgFirst.statusCode).toBe(200);
            expect(typeof msgFirst.headers.etag).toBe("string");
            expect(Buffer.byteLength(msgFirst.body, "utf8")).toBeGreaterThan(25_000);

            const msg304 = await app.inject({
                method: "GET",
                url: `/v1/sessions/${session.id}/messages?scope=main`,
                headers: { ...headers, "if-none-match": String(msgFirst.headers.etag) },
            });
            expect(msg304.statusCode).toBe(304);
            expect(Buffer.byteLength(msg304.body, "utf8")).toBe(0);

            await db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: 31,
                    localId: "local-31",
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "New message" } } },
                },
            });
            const msgAfter = await app.inject({
                method: "GET",
                url: `/v1/sessions/${session.id}/messages?scope=main`,
                headers: { ...headers, "if-none-match": String(msgFirst.headers.etag) },
            });
            expect(msgAfter.statusCode).toBe(200);
            expect(msgAfter.headers.etag).not.toBe(msgFirst.headers.etag);
        });
    });

    it("F8: GET /v1/account/entity-rows/profiles, /v1/account/plugin-settings/:pluginId, and /v1/account/plugin-storage/:pluginId emit ETag and return 304 (0 B)", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const headers = {
            "x-test-user-id": account.id,
            [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
        };

        await withAuthenticatedTestApp(app => {
            registerProfileRowsRoutes(app);
            registerPluginAccountSettingsRoutes(app);
            registerPluginAccountStorageRoutes(app);
        }, async app => {
            for (const url of [
                "/v1/account/entity-rows/profiles",
                "/v1/account/plugin-settings/happier.test-plugin",
                "/v1/account/plugin-storage/happier.test-plugin",
            ]) {
                const first = await app.inject({ method: "GET", url, headers });
                expect(first.statusCode).toBe(200);
                expect(typeof first.headers.etag).toBe("string");
                const second = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headers, "if-none-match": String(first.headers.etag) },
                });
                expect(second.statusCode).toBe(304);
                expect(Buffer.byteLength(second.body, "utf8")).toBe(0);
            }
        });
    });
});
