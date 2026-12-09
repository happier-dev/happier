import { brotliDecompressSync, gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";

import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { enableApiCompression } from "@/app/api/utils/enableApiCompression";

const zlibCounters = vi.hoisted(() => ({
    createBrotliCompressCalls: 0,
    brotliCompressSyncCalls: 0,
    deflateRawSyncCalls: 0,
    gzipSyncCalls: 0,
}));

vi.mock("node:zlib", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:zlib")>();
    return {
        ...actual,
        createBrotliCompress: ((...args: Parameters<typeof actual.createBrotliCompress>) => {
            zlibCounters.createBrotliCompressCalls += 1;
            return actual.createBrotliCompress(...args);
        }) as typeof actual.createBrotliCompress,
        brotliCompressSync: ((...args: Parameters<typeof actual.brotliCompressSync>) => {
            zlibCounters.brotliCompressSyncCalls += 1;
            return actual.brotliCompressSync(...args);
        }) as typeof actual.brotliCompressSync,
        deflateRawSync: ((...args: Parameters<typeof actual.deflateRawSync>) => {
            zlibCounters.deflateRawSyncCalls += 1;
            return actual.deflateRawSync(...args);
        }) as typeof actual.deflateRawSync,
        gzipSync: ((...args: Parameters<typeof actual.gzipSync>) => {
            zlibCounters.gzipSyncCalls += 1;
            return actual.gzipSync(...args);
        }) as typeof actual.gzipSync,
    };
});

import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

interface WireToolShape {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: {
        title?: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
    };
}

async function createAuthedMcpApp(options?: Readonly<{ withApiCompression?: boolean; requireBearer?: string }>): Promise<AppFastify> {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    if (options?.withApiCompression) {
        await enableApiCompression(app);
    }
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any, reply: any) => {
        if (options?.requireBearer && request.headers.authorization !== `Bearer ${options.requireBearer}`) {
            reply.code(401).send({ error: "invalid_token" });
            return reply;
        }
        request.userId = "acct_w60_p6";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    registerRemoteMcpRoutes(typed);
    await typed.ready();
    return typed;
}

describe("Remote MCP /mcp tools/list wire compaction, pre-baked Brotli q4 & cursor pagination (W60-P6)", () => {
    it("serves pre-baked RFC 7932 Brotli q4 for Accept-Encoding: br with bit-exact JSON parity, RFC 9110 negotiation, zero warm recompression, and zero double-encoding", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true });
        try {
            for (const protocolVersion of [MCP_PROTOCOL_VERSION_2025_11_25, MCP_PROTOCOL_VERSION_2026_07_28] as const) {
                const plainRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": protocolVersion,
                        "accept-encoding": "identity",
                    },
                    payload: { jsonrpc: "2.0", id: "plain-ref", method: "tools/list" },
                });
                expect(plainRes.statusCode).toBe(200);
                expect(plainRes.headers["content-encoding"]).toBeUndefined();
                expect(String(plainRes.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
                const plainJson = plainRes.json() as { jsonrpc: string; id: unknown; result: { resultType?: string; tools: WireToolShape[] } };
                expect(plainJson.result.tools.length).toBeGreaterThan(1000);

                // Gzip reference
                const gzipRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": protocolVersion,
                        "accept-encoding": "gzip",
                    },
                    payload: { jsonrpc: "2.0", id: "gzip-ref", method: "tools/list" },
                });
                expect(gzipRes.statusCode).toBe(200);
                expect(gzipRes.headers["content-encoding"]).toBe("gzip");
                const gzipParsed = JSON.parse(gunzipSync(gzipRes.rawPayload).toString("utf8"));
                expect(gzipParsed).toEqual({ ...plainJson, id: "gzip-ref" });

                // Cold Brotli warmup (compiles pre-baked Brotli q4 stream once per protocol version)
                zlibCounters.createBrotliCompressCalls = 0;
                zlibCounters.brotliCompressSyncCalls = 0;
                const brWarmup = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": protocolVersion,
                        "accept-encoding": "br, gzip, deflate",
                    },
                    payload: { jsonrpc: "2.0", id: "br-warmup", method: "tools/list" },
                });
                expect(brWarmup.statusCode).toBe(200);
                expect(brWarmup.headers["content-encoding"]).toBe("br");
                expect(String(brWarmup.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
                // Pre-baked Brotli q4 cuts full tools/list by >38% vs gzip (~690 KB -> ~395 KB).
                expect(brWarmup.rawPayload.byteLength).toBeLessThan(Math.floor(gzipRes.rawPayload.byteLength * 0.65));
                const brWarmupParsed = JSON.parse(brotliDecompressSync(brWarmup.rawPayload).toString("utf8"));
                expect(brWarmupParsed).toEqual({ ...plainJson, id: "br-warmup" });

                // Warm Brotli requests across all JSON-RPC id shapes must do ZERO compression calls.
                zlibCounters.createBrotliCompressCalls = 0;
                zlibCounters.brotliCompressSyncCalls = 0;
                zlibCounters.deflateRawSyncCalls = 0;
                zlibCounters.gzipSyncCalls = 0;
                const idCases: Array<string | number | null> = [
                    0,
                    42,
                    null,
                    "req-\"quoted\"-\\-🚀-日本語",
                    "long-" + "x".repeat(70_000),
                ];
                for (const id of idCases) {
                    const brRes = await app.inject({
                        method: "POST",
                        url: "/mcp",
                        headers: {
                            "mcp-protocol-version": protocolVersion,
                            "accept-encoding": "br, gzip;q=0.8",
                        },
                        payload: { jsonrpc: "2.0", id, method: "tools/list" },
                    });
                    expect(brRes.statusCode).toBe(200);
                    expect(brRes.headers["content-encoding"]).toBe("br");
                    const parsed = JSON.parse(brotliDecompressSync(brRes.rawPayload).toString("utf8"));
                    expect(parsed).toEqual({ ...plainJson, id });
                }
                expect(zlibCounters.createBrotliCompressCalls).toBe(0);
                expect(zlibCounters.brotliCompressSyncCalls).toBe(0);
                expect(zlibCounters.deflateRawSyncCalls).toBe(0);
                expect(zlibCounters.gzipSyncCalls).toBe(0);
            }

            // RFC 9110 Accept-Encoding q-value negotiation
            const qCases: ReadonlyArray<readonly [string, string | undefined]> = [
                ["br;q=0, gzip", "gzip"],
                ["br;q=0.5, gzip;q=0.9", "gzip"],
                ["gzip;q=0.8, br;q=0.9", "br"],
                ["br;q=0, gzip;q=0", undefined],
                ["identity", undefined],
            ];
            for (const [acceptEncoding, expectedEncoding] of qCases) {
                const res = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25,
                        "accept-encoding": acceptEncoding,
                    },
                    payload: { jsonrpc: "2.0", id: "q-check", method: "tools/list" },
                });
                expect(res.statusCode).toBe(200);
                expect(res.headers["content-encoding"], `accept-encoding=${acceptEncoding}`).toBe(expectedEncoding);
            }
        } finally {
            await app.close();
        }
    }, 120_000);

    it("losslessly compacts Draft-7 schema noise ($schema, empty required, default additionalProperties: true) while preserving additionalProperties: false", async () => {
        const app = await createAuthedMcpApp();
        try {
            const res = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
            });
            expect(res.statusCode).toBe(200);
            const tools = (res.json() as { result: { tools: WireToolShape[] } }).result.tools;
            expect(tools.length).toBeGreaterThan(1000);

            let schemaDirectiveKeys = 0;
            let preservedLiteralSchemaProperties = 0;
            let emptyRequired = 0;
            let additionalTrue = 0;
            let additionalFalse = 0;
            const mapKeywords = new Set(["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"]);
            const arrayKeywords = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
            const childKeywords = new Set(["not", "if", "then", "else", "items", "contains", "additionalItems", "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "propertyNames"]);
            const walkSchemaNode = (node: unknown): void => {
                if (!node || typeof node !== "object" || Array.isArray(node)) return;
                const rec = node as Record<string, unknown>;
                if ("$schema" in rec) schemaDirectiveKeys += 1;
                if (Array.isArray(rec.required) && rec.required.length === 0) emptyRequired += 1;
                if (rec.additionalProperties === true) additionalTrue += 1;
                if (rec.additionalProperties === false) additionalFalse += 1;
                for (const [k, value] of Object.entries(rec)) {
                    if (mapKeywords.has(k) && value && typeof value === "object" && !Array.isArray(value)) {
                        for (const [propKey, propVal] of Object.entries(value as Record<string, unknown>)) {
                            if (k === "properties" && propKey === "$schema") preservedLiteralSchemaProperties += 1;
                            walkSchemaNode(propVal);
                        }
                    } else if (arrayKeywords.has(k) && Array.isArray(value)) {
                        value.forEach(walkSchemaNode);
                    } else if (childKeywords.has(k)) {
                        if (k === "items" && Array.isArray(value)) value.forEach(walkSchemaNode);
                        else walkSchemaNode(value);
                    }
                }
            };
            for (const tool of tools) {
                expect(tool.inputSchema).toMatchObject({ type: "object" });
                walkSchemaNode(tool.inputSchema);
            }
            expect(schemaDirectiveKeys).toBe(0);
            expect(preservedLiteralSchemaProperties).toBeGreaterThan(0);
            expect(emptyRequired).toBe(0);
            expect(additionalTrue).toBe(0);
            expect(additionalFalse).toBeGreaterThan(10_000);
        } finally {
            await app.close();
        }
    }, 60_000);

    it("supports MCP-spec cursor/nextCursor pagination with 100% deterministic coverage, 0 duplicates/omissions, >15x page wire reduction, and fail-closed invalid params", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true });
        try {
            const fullRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    "accept-encoding": "gzip",
                },
                payload: { jsonrpc: "2.0", id: "full", method: "tools/list" },
            });
            const fullTools = (JSON.parse(gunzipSync(fullRes.rawPayload).toString("utf8")) as {
                result: { tools: WireToolShape[] };
            }).result.tools;
            const fullGzipBytes = fullRes.rawPayload.byteLength;

            // Walk via cursor: "" (default page size 50)
            const collected: WireToolShape[] = [];
            let cursor: string | undefined = "";
            let pageCount = 0;
            let firstPageBrBytes = 0;
            while (cursor !== undefined) {
                const pageRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                        "accept-encoding": "br, gzip",
                    },
                    payload: {
                        jsonrpc: "2.0",
                        id: `page-${pageCount}`,
                        method: "tools/list",
                        params: { cursor },
                    },
                });
                expect(pageRes.statusCode).toBe(200);
                expect(pageRes.headers["content-encoding"]).toBe("br");
                if (pageCount === 0) {
                    firstPageBrBytes = pageRes.rawPayload.byteLength;
                }
                const parsed = JSON.parse(brotliDecompressSync(pageRes.rawPayload).toString("utf8")) as {
                    jsonrpc: string;
                    id: string;
                    result: { resultType?: string; tools: WireToolShape[]; nextCursor?: string };
                };
                expect(parsed.id).toBe(`page-${pageCount}`);
                expect(parsed.result.resultType).toBeDefined();
                expect(parsed.result.tools.length).toBeGreaterThan(0);
                expect(parsed.result.tools.length).toBeLessThanOrEqual(50);
                collected.push(...parsed.result.tools);
                cursor = parsed.result.nextCursor;
                pageCount += 1;
                expect(pageCount).toBeLessThan(100);
            }

            expect(collected.map((t) => t.name)).toEqual(fullTools.map((t) => t.name));
            expect(new Set(collected.map((t) => t.name)).size).toBe(fullTools.length);
            // Single page Brotli must shrink by >15x vs full gzip (~25 KB vs ~690 KB).
            expect(firstPageBrBytes).toBeLessThan(Math.floor(fullGzipBytes / 15));

            // Fail-closed validation on invalid cursors and limits
            for (const badParams of [
                { cursor: "not-a-valid-cursor" },
                { cursor: "v1:99999999:50" },
                { limit: 0 },
                { limit: -10 },
                { limit: 1.5 },
                { limit: "50" },
            ]) {
                const badRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 },
                    payload: { jsonrpc: "2.0", id: "bad", method: "tools/list", params: badParams },
                });
                expect(badRes.statusCode).toBe(200);
                expect(badRes.json()).toMatchObject({
                    jsonrpc: "2.0",
                    id: "bad",
                    error: { code: -32602 },
                });
            }
        } finally {
            await app.close();
        }
    }, 120_000);

    it("supports compact and query discovery via top-level params and _meta passthrough, and keeps 401 fail-closed", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true, requireBearer: "valid-pat" });
        try {
            // Unauthenticated request with br + cursor + compact still fails closed with 401
            const unauth = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    "accept-encoding": "br, gzip",
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: "unauth",
                    method: "tools/list",
                    params: { cursor: "", compact: true },
                },
            });
            expect(unauth.statusCode).toBe(401);

            const authHeaders = {
                authorization: "Bearer valid-pat",
                "accept-encoding": "br, gzip",
                "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25,
            };

            // Full compact catalog shrinks >10x raw and >10x compressed
            const compactRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: authHeaders,
                payload: {
                    jsonrpc: "2.0",
                    id: "compact-all",
                    method: "tools/list",
                    params: { compact: true },
                },
            });
            expect(compactRes.statusCode).toBe(200);
            expect(compactRes.headers["content-encoding"]).toBe("br");
            expect(compactRes.rawPayload.byteLength).toBeLessThan(80_000);
            const compactJson = JSON.parse(brotliDecompressSync(compactRes.rawPayload).toString("utf8")) as {
                result: { tools: WireToolShape[]; nextCursor?: string };
            };
            expect(compactJson.result.tools.length).toBeGreaterThan(1000);
            expect(compactJson.result.nextCursor).toBeUndefined();
            for (const tool of compactJson.result.tools.slice(0, 20)) {
                expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
                expect(typeof tool.name).toBe("string");
                expect(typeof tool.description).toBe("string");
                expect(typeof tool.annotations.readOnlyHint).toBe("boolean");
            }

            // Query + limit via _meta passthrough (used by MCP SDK bridges)
            const filteredRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: authHeaders,
                payload: {
                    jsonrpc: "2.0",
                    id: "meta-query",
                    method: "tools/list",
                    params: {
                        cursor: "",
                        _meta: {
                            "happier/toolsList": {
                                query: "session",
                                limit: 15,
                                compact: true,
                            },
                        },
                    },
                },
            });
            expect(filteredRes.statusCode).toBe(200);
            const filteredBody = filteredRes.headers["content-encoding"] === "br"
                ? brotliDecompressSync(filteredRes.rawPayload).toString("utf8")
                : filteredRes.body;
            const filteredJson = JSON.parse(filteredBody) as {
                result: { tools: WireToolShape[]; nextCursor?: string };
            };
            expect(filteredJson.result.tools.length).toBeGreaterThan(0);
            expect(filteredJson.result.tools.length).toBeLessThanOrEqual(15);
            for (const tool of filteredJson.result.tools) {
                const haystack = `${tool.name} ${tool.description} ${tool.annotations.title ?? ""}`.toLowerCase();
                expect(haystack).toContain("session");
                expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
            }
        } finally {
            await app.close();
        }
    }, 120_000);
});
