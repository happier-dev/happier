import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountProfileSchema } from "@happier-dev/protocol/account/profile";

import { db } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerAccountProfileRoute } from "./account/registerAccountProfileRoute";
import { registerSessionListingRoutes } from "./session/registerSessionListingRoutes";

describe("W86 Net Wire Right-Sizing P4 (Server SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w86-wire-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("serves slim GET /v2/sessions/:sessionId?projection=status (-95%+ wire bytes) with ETag/304, mutation invalidation, and fail-closed auth", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
        });
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 Owner" },
        });
        const stranger = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 Stranger" },
        });
        const heavyMetadata = JSON.stringify({
            path: "/workspace/monorepo",
            host: "dev-box-01",
            summary: "m".repeat(16_384),
        });
        const heavyAgentState = JSON.stringify({
            controlledByUser: false,
            transcriptPreview: "a".repeat(16_384),
        });
        const session = await db.session.create({
            data: {
                tag: `w86-status-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                active: true,
                metadata: heavyMetadata,
                metadataVersion: 3,
                agentState: heavyAgentState,
                agentStateVersion: 5,
            },
        });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user" });
        const strangerToken = await createAccountTokenForTests(stranger.id, { kind: "account", authority: "present_user" });
        const ownerHeaders = { authorization: `Bearer ${ownerToken}` };

        await withAuthenticatedTestApp(registerSessionListingRoutes, async (app) => {
            const fullRes = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}`,
                headers: ownerHeaders,
            });
            expect(fullRes.statusCode).toBe(200);
            expect(fullRes.rawPayload.byteLength).toBeGreaterThan(32_000);

            const statusRes = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}?projection=status`,
                headers: ownerHeaders,
            });
            expect(statusRes.statusCode, `status body: ${statusRes.body}`).toBe(200);
            expect(statusRes.rawPayload.byteLength).toBeLessThan(1_000);
            expect(statusRes.rawPayload.byteLength / fullRes.rawPayload.byteLength).toBeLessThan(0.05);

            const body = statusRes.json() as { session: Record<string, unknown> };
            expect(body.session.id).toBe(session.id);
            expect(body.session.active).toBe(true);
            expect(body.session.encryptionMode).toBe("plain");
            expect(body.session.metadataVersion).toBe(3);
            expect(body.session.agentStateVersion).toBe(5);
            expect("metadata" in body.session).toBe(false);
            expect("agentState" in body.session).toBe(false);
            expect("ownerMetadata" in body.session).toBe(false);

            const etag = String(statusRes.headers.etag ?? "");
            expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
            expect(statusRes.headers["cache-control"]).toBe("private, no-cache");

            const notModified = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}?projection=status`,
                headers: { ...ownerHeaders, "if-none-match": etag },
            });
            expect(notModified.statusCode).toBe(304);
            expect(notModified.headers["cache-control"]).toBe("private, no-cache");
            expect(notModified.rawPayload.byteLength).toBe(0);

            // Real active transition invalidates ETag immediately
            await db.session.update({
                where: { id: session.id },
                data: { active: false },
            });
            const afterStop = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}?projection=status`,
                headers: { ...ownerHeaders, "if-none-match": etag },
            });
            expect(afterStop.statusCode).toBe(200);
            expect((afterStop.json() as { session: { active: boolean } }).session.active).toBe(false);
            expect(afterStop.headers.etag).not.toBe(etag);

            // Fail-closed authorization for non-owner
            const strangerRes = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}?projection=status`,
                headers: { authorization: `Bearer ${strangerToken}` },
            });
            expect(strangerRes.statusCode).toBe(404);
        }, { authentication: "real" });
    });

    it("emits single-pass strong ETag and 304 (0 body bytes) on /v2/sessions and /v2/sessions/active with immediate invalidation", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
        });
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 List Owner" },
        });
        const session = await db.session.create({
            data: {
                tag: `w86-list-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                active: true,
                metadata: JSON.stringify({ path: "/workspace/app" }),
                metadataVersion: 1,
            },
        });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${ownerToken}` };

        await withAuthenticatedTestApp(registerSessionListingRoutes, async (app) => {
            for (const url of ["/v2/sessions", "/v2/sessions/active"]) {
                const first = await app.inject({ method: "GET", url, headers });
                expect(first.statusCode, `${url}: ${first.body}`).toBe(200);
                expect(first.headers["content-type"]).toContain("application/json");
                expect(first.headers["cache-control"], `${url} 200 cache-control`).toBe("private, no-cache");
                const etag = String(first.headers.etag ?? "");
                expect(etag).toMatch(/^"[a-f0-9]{64}"$/);

                const second = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headers, "if-none-match": etag },
                });
                expect(second.statusCode, `${url} expected 304`).toBe(304);
                expect(second.headers["cache-control"], `${url} 304 cache-control`).toBe("private, no-cache");
                expect(second.rawPayload.byteLength).toBe(0);
                expect(second.headers.etag).toBe(etag);
            }

            // Mutation invalidates /v2/sessions ETag
            const before = await app.inject({ method: "GET", url: "/v2/sessions", headers });
            const oldEtag = String(before.headers.etag ?? "");
            await db.session.update({
                where: { id: session.id },
                data: { active: false },
            });
            const after = await app.inject({
                method: "GET",
                url: "/v2/sessions",
                headers: { ...headers, "if-none-match": oldEtag },
            });
            expect(after.statusCode).toBe(200);
            expect(after.headers.etag).not.toBe(oldEtag);
        }, { authentication: "real" });
    });

    it("enforces strong ETag byte fidelity and private, no-cache on GET /v1/account/profile (full, self, and connected-accounts)", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
        });
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W87 Profile ETag User" },
        });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${ownerToken}` };
        const connectedAccountsHeaders = {
            ...headers,
            accept: "application/json;happier-account-profile-projection=connected-accounts-v1",
        };

        let nowMs = 1_770_000_000_000;
        const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
        try {
            await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
                // 1. Full profile carries its read time in the body, outside the ETag
                const full1 = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
                expect(full1.statusCode).toBe(200);
                expect(full1.headers["cache-control"]).toBe("private, no-cache");
                const full1Body = full1.json() as { timestamp?: number };
                expect(full1Body.timestamp).toBe(nowMs);
                const full1Etag = String(full1.headers.etag ?? "");
                expect(full1Etag).toMatch(/^"[a-f0-9]{64}"$/);

                // Exact same timestamp & body -> 304 with Cache-Control: private, no-cache
                const fullSameTs = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...headers, "if-none-match": full1Etag },
                });
                expect(fullSameTs.statusCode).toBe(304);
                expect(fullSameTs.headers["cache-control"]).toBe("private, no-cache");
                expect(fullSameTs.rawPayload.byteLength).toBe(0);

                // The read time alone is no profile change, so it must not cost a full download.
                nowMs += 5_000;
                const fullNextTs = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...headers, "if-none-match": full1Etag },
                });
                expect(fullNextTs.statusCode).toBe(304);
                expect(fullNextTs.headers["cache-control"]).toBe("private, no-cache");

                await db.account.update({ where: { id: owner.id }, data: { name: "Renamed" } });
                const fullRenamed = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...headers, "if-none-match": full1Etag },
                });
                expect(fullRenamed.statusCode).toBe(200);
                expect(fullRenamed.headers.etag).not.toBe(full1Etag);
                expect((fullRenamed.json() as { timestamp?: number }).timestamp).toBe(nowMs);

                // 2. Self projection follows the same rule
                const self1 = await app.inject({ method: "GET", url: "/v1/account/profile?projection=self", headers });
                expect(self1.statusCode).toBe(200);
                expect(self1.headers["cache-control"]).toBe("private, no-cache");
                const self1Etag = String(self1.headers.etag ?? "");
                nowMs += 5_000;
                const selfNextTs = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile?projection=self",
                    headers: { ...headers, "if-none-match": self1Etag },
                });
                expect(selfNextTs.statusCode).toBe(304);

                // 3. connected-accounts projection omits timestamp so body bytes are stable and 304 stays valid across time
                const ca1 = await app.inject({ method: "GET", url: "/v1/account/profile", headers: connectedAccountsHeaders });
                expect(ca1.statusCode).toBe(200);
                expect(ca1.headers["cache-control"]).toBe("private, no-cache");
                const ca1Body = ca1.json() as Record<string, unknown>;
                expect("timestamp" in ca1Body).toBe(false);
                const parsedCa1 = AccountProfileSchema.parse(ca1Body);
                expect(parsedCa1.id).toBe(owner.id);
                expect(parsedCa1.timestamp).toBe(0);
                const ca1Etag = String(ca1.headers.etag ?? "");
                expect(ca1Etag).toMatch(/^"[a-f0-9]{64}"$/);

                nowMs += 60_000;
                const ca304 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...connectedAccountsHeaders, "if-none-match": ca1Etag },
                });
                expect(ca304.statusCode).toBe(304);
                expect(ca304.headers["cache-control"]).toBe("private, no-cache");
                expect(ca304.rawPayload.byteLength).toBe(0);
            }, { authentication: "real" });
        } finally {
            nowSpy.mockRestore();
        }
    });
});
