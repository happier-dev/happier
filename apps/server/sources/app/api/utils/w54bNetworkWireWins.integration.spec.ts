import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from "@happier-dev/protocol/connect/qualifiedConnectedAccountsV4";
import Fastify, { type FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, gunzipSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { enableApiCompression } from "./enableApiCompression";
import { featuresRoutes } from "../routes/features/featuresRoutes";
import { registerAccountSettingsRoutes } from "../routes/account/registerAccountSettingsRoutes";
import { registerSessionOrganizationRoutes } from "../routes/session/registerSessionOrganizationRoutes";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../testkit/sqliteFastify";

async function withCompressedApp(run: (app: FastifyInstance) => Promise<void>) {
    const app = Fastify();
    try {
        await enableApiCompression(app);
        await run(app);
    } finally {
        await app.close();
    }
}

describe("W54-B network wire & compression wins", () => {
    describe("enableApiCompression route coverage", () => {
        it("compresses public share viewer bundles (/s/_viewer/:id.js, /s/:id/viewer.js, /s/:id) with brotli and gzip", async () => {
            const viewerBundle = "export function renderShareViewer(state) { return state.title + state.body; }\n".repeat(4000);
            const rawBytes = Buffer.byteLength(viewerBundle, "utf8");

            await withCompressedApp(async (app) => {
                app.get("/s/_viewer/:id.js", (_req, reply) =>
                    reply.type("application/javascript; charset=utf-8").send(viewerBundle));
                app.get("/s/:id/viewer.js", (_req, reply) =>
                    reply.type("application/javascript; charset=utf-8").send(viewerBundle));
                app.get("/s/:id", (_req, reply) =>
                    reply.type("text/html; charset=utf-8").send("<html><body>" + "share-viewer-shell ".repeat(200) + "</body></html>"));

                const brRes = await app.inject({
                    method: "GET",
                    url: "/s/_viewer/abc123.js",
                    headers: { "accept-encoding": "br, gzip" },
                });
                expect(brRes.statusCode).toBe(200);
                expect(brRes.headers["content-encoding"]).toBe("br");
                expect(brRes.rawPayload.byteLength).toBeLessThan(Math.floor(rawBytes / 10));
                expect(brotliDecompressSync(brRes.rawPayload).toString("utf8")).toBe(viewerBundle);

                const legacyRes = await app.inject({
                    method: "GET",
                    url: "/s/demo-share/viewer.js",
                    headers: { "accept-encoding": "gzip" },
                });
                expect(legacyRes.statusCode).toBe(200);
                expect(legacyRes.headers["content-encoding"]).toBe("gzip");
                expect(gunzipSync(legacyRes.rawPayload).toString("utf8")).toBe(viewerBundle);

                const htmlRes = await app.inject({
                    method: "GET",
                    url: "/s/demo-share",
                    headers: { "accept-encoding": "gzip" },
                });
                expect(htmlRes.statusCode).toBe(200);
                expect(htmlRes.headers["content-encoding"]).toBe("gzip");
                expect(gunzipSync(htmlRes.rawPayload).toString("utf8")).toContain("share-viewer-shell");
            });
        });

        it("compresses /mcp tools/call and /.well-known/mcp/server-card.json without double-encoding pre-gzipped tools/list", async () => {
            const bigToolCall = {
                jsonrpc: "2.0",
                id: 1,
                result: { content: [{ type: "text", text: "session-transcript-line\n".repeat(400) }] },
            };
            const preEncodedList = gzipSync(JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                result: { tools: Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, description: "desc ".repeat(20) })) },
            }));
            const serverCard = { version: "1.0", capabilities: { tools: { listChanged: false }, notes: "mcp-card ".repeat(200) } };

            await withCompressedApp(async (app) => {
                app.post("/mcp", (req, reply) => {
                    const body = req.body as { method?: string };
                    if (body?.method === "tools/list") {
                        return reply
                            .type("application/json; charset=utf-8")
                            .header("content-encoding", "gzip")
                            .send(preEncodedList);
                    }
                    return reply.type("application/json; charset=utf-8").send(bigToolCall);
                });
                app.get("/.well-known/mcp/server-card.json", (_req, reply) => reply.send(serverCard));

                const callRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call" },
                    headers: { "accept-encoding": "br, gzip" },
                });
                expect(callRes.statusCode).toBe(200);
                expect(callRes.headers["content-encoding"]).toBe("br");
                expect(JSON.parse(brotliDecompressSync(callRes.rawPayload).toString("utf8"))).toEqual(bigToolCall);

                const listRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
                    headers: { "accept-encoding": "br, gzip" },
                });
                expect(listRes.statusCode).toBe(200);
                expect(listRes.headers["content-encoding"]).toBe("gzip");
                expect(listRes.rawPayload).toEqual(preEncodedList);

                const cardRes = await app.inject({
                    method: "GET",
                    url: "/.well-known/mcp/server-card.json",
                    headers: { "accept-encoding": "gzip" },
                });
                expect(cardRes.statusCode).toBe(200);
                expect(cardRes.headers["content-encoding"]).toBe("gzip");
                expect(JSON.parse(gunzipSync(cardRes.rawPayload).toString("utf8"))).toEqual(serverCard);
            });
        });

        it.each([
            ["POST", PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH],
            ["GET", "/v4/connect/qualified/provider-account-usage/history"],
        ] as const)("compresses finite V4 provider-account-usage NDJSON on %s %s with exact frame parity", async (method, url) => {
            const lines = Array.from({ length: 60 }, (_, index) =>
                JSON.stringify({ v: 1, dayIndex: index, providerId: "anthropic", inputTokens: 12000 + index, outputTokens: 4500 + index }) + "\n");
            const expected = lines.join("");

            await withCompressedApp(async (app) => {
                app.route({ method, url, handler: (_req, reply) => reply.type("application/x-ndjson").send(Readable.from(lines)) });
                const identity = await app.inject({ method, url, headers: { "accept-encoding": "identity" } });
                expect(identity.statusCode).toBe(200);
                expect(identity.headers["content-encoding"]).toBeUndefined();
                expect(identity.body).toBe(expected);

                const res = await app.inject({
                    method,
                    url,
                    headers: { "accept-encoding": "br, gzip" },
                });
                expect(res.statusCode).toBe(200);
                expect(res.headers["content-encoding"]).toBe("br");
                expect(res.rawPayload.byteLength).toBeLessThan(Math.floor(Buffer.byteLength(expected, "utf8") / 5));
                expect(brotliDecompressSync(res.rawPayload).toString("utf8")).toBe(expected);
            });
        });

        it("delivers a compressed day-summary frame before the remaining batch work settles", async () => {
            const first = '{"index":0,"kind":"source","value":null}\n';
            const last = '{"index":1,"kind":"read_failed"}\n';
            const remainingQuery = Promise.withResolvers<void>();
            await withCompressedApp(async app => {
                app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, (_req, reply) => {
                    const frames = async function* () {
                        yield first;
                        await remainingQuery.promise;
                        yield last;
                    };
                    return reply.type("application/x-ndjson").send(Readable.from(frames()));
                });
                const origin = await app.listen({ host: "127.0.0.1", port: 0 });
                try {
                    const response = await fetch(origin + PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, {
                        method: "POST",
                        headers: { "accept-encoding": "br" },
                        signal: AbortSignal.timeout(2000),
                    });
                    expect(response.headers.get("content-encoding")).toBe("br");
                    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
                    let body = "";
                    while (!body.includes("\n")) {
                        const chunk = await reader.read();
                        expect(chunk.done).toBe(false);
                        body += chunk.value;
                    }
                    expect(body).toBe(first);
                    remainingQuery.resolve();
                    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) body += chunk.value;
                    expect(body).toBe(first + last);
                } finally {
                    remainingQuery.resolve();
                }
            });
        });
    });

    describe("Conditional ETag / 304 Not Modified on hot versioned endpoints", () => {
        let harness: LightSqliteHarness;

        beforeAll(async () => {
            harness = await createLightSqliteHarness({
                tempDirPrefix: "happier-w54b-wire-wins-",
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
                () => db.sessionOrganizationFolder.deleteMany(),
                () => db.sessionOrganizationCheckpoint.deleteMany(),
                () => db.accountChange.deleteMany(),
                () => db.repeatKey.deleteMany(),
                () => db.account.deleteMany(),
            ]);
        });

        it("emits ETag and serves 304 Not Modified for /v1/features and /v1/features/authenticated", async () => {
            const account = await db.account.create({
                data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
                select: { id: true },
            });
            await withAuthenticatedTestApp(app => featuresRoutes(app), async (app) => {
                const first = await app.inject({ method: "GET", url: "/v1/features" });
                expect(first.statusCode).toBe(200);
                const rawBytes = Buffer.byteLength(first.body, "utf8");
                const gzBytes = gzipSync(first.body).byteLength;
                const brBytes = brotliCompressSync(first.body, {
                    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
                }).byteLength;

                const etag = first.headers.etag;
                expect(typeof etag).toBe("string");
                expect(String(etag).startsWith("\"")).toBe(true);

                const hit = await app.inject({
                    method: "GET",
                    url: "/v1/features",
                    headers: { "if-none-match": String(etag) },
                });
                expect(hit.statusCode).toBe(304);
                expect(hit.body).toBe("");
                expect(hit.headers.etag).toBe(etag);

                const miss = await app.inject({
                    method: "GET",
                    url: "/v1/features",
                    headers: { "if-none-match": "\"stale-etag\"" },
                });
                expect(miss.statusCode).toBe(200);
                expect(miss.headers.etag).toBe(etag);

                const authFirst = await app.inject({
                    method: "GET",
                    url: "/v1/features/authenticated",
                    headers: { "x-test-user-id": account.id },
                });
                expect(authFirst.statusCode).toBe(200);
                const authEtag = authFirst.headers.etag;
                expect(typeof authEtag).toBe("string");

                const authHit = await app.inject({
                    method: "GET",
                    url: "/v1/features/authenticated",
                    headers: { "x-test-user-id": account.id, "if-none-match": String(authEtag) },
                });
                expect(authHit.statusCode).toBe(304);
                expect(authHit.body).toBe("");
            });
        });

        it("emits ETag and serves 304 Not Modified for /v2/account/settings and /v1/account/settings while updating ETag on mutation", async () => {
            const account = await db.account.create({
                data: {
                    ...createSignedAccountContentBinding(),
                    encryptionMode: "e2ee",
                    settings: "ciphertext-v1-" + "a".repeat(2048),
                    settingsVersion: 3,
                },
                select: { id: true },
            });
            await withAuthenticatedTestApp(app => registerAccountSettingsRoutes(app), async (app) => {
                const v2First = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": account.id },
                });
                expect(v2First.statusCode).toBe(200);
                const v2Etag = v2First.headers.etag;
                expect(typeof v2Etag).toBe("string");

                const v2Hit = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": account.id, "if-none-match": String(v2Etag) },
                });
                expect(v2Hit.statusCode).toBe(304);
                expect(v2Hit.body).toBe("");
                expect(v2Hit.headers.etag).toBe(v2Etag);
                expect(v2Hit.headers["x-happier-account-settings-protocols"]).toBe("remote-alert-policy-v1");
                expect(v2Hit.headers["x-happier-account-remote-alert-policy-status"]).toBeDefined();

                const v1First = await app.inject({
                    method: "GET",
                    url: "/v1/account/settings",
                    headers: { "x-test-user-id": account.id },
                });
                expect(v1First.statusCode).toBe(200);
                const v1Etag = v1First.headers.etag;
                expect(typeof v1Etag).toBe("string");

                const v1Hit = await app.inject({
                    method: "GET",
                    url: "/v1/account/settings",
                    headers: { "x-test-user-id": account.id, "if-none-match": String(v1Etag) },
                });
                expect(v1Hit.statusCode).toBe(304);
                expect(v1Hit.body).toBe("");

                await db.account.update({
                    where: { id: account.id },
                    data: { settings: "ciphertext-v2-" + "b".repeat(2048), settingsVersion: 4 },
                });
                const v2AfterUpdate = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": account.id, "if-none-match": String(v2Etag) },
                });
                expect(v2AfterUpdate.statusCode).toBe(200);
                expect(v2AfterUpdate.headers.etag).not.toBe(v2Etag);
                expect(v2AfterUpdate.json()).toMatchObject({ version: 4 });
            });
        });

        it("serves 304 for readable plain /v2/account/settings but returns 503 before ETag/304 when plain storage is unavailable", async () => {
            const readablePlain = await db.account.create({
                data: {
                    publicKey: "pk-w54b-plain-readable",
                    encryptionMode: "plain",
                    settings: JSON.stringify({ t: "plain", v: { schemaVersion: 2 } }),
                    settingsVersion: 2,
                },
                select: { id: true },
            });
            const unreadablePlain = await db.account.create({
                data: {
                    publicKey: "pk-w54b-plain-unreadable",
                    encryptionMode: "plain",
                    settings: "retained-e2ee-ciphertext",
                    settingsVersion: 2,
                },
                select: { id: true },
            });
            await withAuthenticatedTestApp(app => registerAccountSettingsRoutes(app), async (app) => {
                const first = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": readablePlain.id },
                });
                expect(first.statusCode).toBe(200);
                const etag = first.headers.etag;
                expect(typeof etag).toBe("string");

                const hit = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": readablePlain.id, "if-none-match": String(etag) },
                });
                expect(hit.statusCode).toBe(304);
                expect(hit.body).toBe("");
                expect(hit.headers.etag).toBe(etag);

                const unavailableWildcard = await app.inject({
                    method: "GET",
                    url: "/v2/account/settings",
                    headers: { "x-test-user-id": unreadablePlain.id, "if-none-match": "*" },
                });
                expect(unavailableWildcard.statusCode).toBe(503);
                expect(unavailableWildcard.json()).toEqual({ error: "account_settings_storage_unavailable" });
                expect(unavailableWildcard.headers.etag).toBeUndefined();
            });
        });

        it("emits ETag and serves 304 Not Modified for /v2/session-organization", async () => {
            const account = await db.account.create({
                data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
                select: { id: true },
            });
            await withAuthenticatedTestApp(app => registerSessionOrganizationRoutes(app), async (app) => {
                const first = await app.inject({
                    method: "GET",
                    url: "/v2/session-organization",
                    headers: { "x-test-user-id": account.id },
                });
                expect(first.statusCode).toBe(200);
                const etag = first.headers.etag;
                expect(typeof etag).toBe("string");

                const hit = await app.inject({
                    method: "GET",
                    url: "/v2/session-organization",
                    headers: { "x-test-user-id": account.id, "if-none-match": String(etag) },
                });
                expect(hit.statusCode).toBe(304);
                expect(hit.body).toBe("");
                expect(hit.headers.etag).toBe(etag);

                const miss = await app.inject({
                    method: "GET",
                    url: "/v2/session-organization",
                    headers: { "x-test-user-id": account.id, "if-none-match": "\"outdated\"" },
                });
                expect(miss.statusCode).toBe(200);
                expect(miss.headers.etag).toBe(etag);
            });
        });
    });
});
