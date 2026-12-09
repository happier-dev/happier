import { gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";

import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";

const zlibCounters = vi.hoisted(() => ({
    gzipSyncCalls: 0,
    deflateRawSyncCalls: 0,
    deflateSyncCalls: 0,
}));

vi.mock("node:zlib", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:zlib")>();
    return {
        ...actual,
        gzipSync: ((...args: Parameters<typeof actual.gzipSync>) => {
            zlibCounters.gzipSyncCalls += 1;
            return actual.gzipSync(...args);
        }) as typeof actual.gzipSync,
        deflateRawSync: ((...args: Parameters<typeof actual.deflateRawSync>) => {
            zlibCounters.deflateRawSyncCalls += 1;
            return actual.deflateRawSync(...args);
        }) as typeof actual.deflateRawSync,
        deflateSync: ((...args: Parameters<typeof actual.deflateSync>) => {
            zlibCounters.deflateSyncCalls += 1;
            return actual.deflateSync(...args);
        }) as typeof actual.deflateSync,
    };
});

import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

function createMinimalAuthedApp(): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any) => {
        request.userId = "acct_gzip_cost_contract";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    return typed;
}

describe("registerRemoteMcpRoutes W50-C gzip wire negotiation & cold index cost contracts", () => {
    it("serves pre-compressed single-member RFC 1952 gzip for Accept-Encoding: gzip with bit-exact parity and zero warm re-compression", async () => {
        const app = createMinimalAuthedApp();
        registerRemoteMcpRoutes(app);
        await app.ready();

        try {
            // Uncompressed baseline (no Accept-Encoding header)
            const plainRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "baseline-plain", method: "tools/list" },
            });
            expect(plainRes.statusCode).toBe(200);
            expect(plainRes.headers["content-encoding"]).toBeUndefined();
            expect(String(plainRes.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
            const baselineResult = (plainRes.json() as { result: { resultType?: string; tools: unknown[] } }).result;
            const baselineTools = baselineResult.tools;
            expect(baselineTools.length).toBeGreaterThan(500);

            // Warm up gzip tail cache once (exactly 1 deflateRawSync call).
            zlibCounters.gzipSyncCalls = 0;
            zlibCounters.deflateRawSyncCalls = 0;
            zlibCounters.deflateSyncCalls = 0;
            const firstGzip = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    "accept-encoding": "gzip",
                },
                payload: { jsonrpc: "2.0", id: "gzip-warmup", method: "tools/list" },
            });
            expect(firstGzip.statusCode).toBe(200);
            expect(firstGzip.headers["content-encoding"]).toBe("gzip");
            expect(String(firstGzip.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
            expect(firstGzip.rawPayload.byteLength).toBeLessThan(plainRes.rawPayload.byteLength / 6);
            expect(zlibCounters.deflateRawSyncCalls).toBe(1);

            // Warm gzip requests across all JSON-RPC id shapes (including >65KB string id for multi-block stored deflate).
            const longId = "id-" + "x".repeat(70_000);
            const idCases: Array<string | number | null> = [
                42,
                "req-warm-gzip",
                "req-\"quoted\"-\\-🚀-日本語",
                null,
                longId,
            ];
            zlibCounters.gzipSyncCalls = 0;
            zlibCounters.deflateRawSyncCalls = 0;
            zlibCounters.deflateSyncCalls = 0;
            for (const id of idCases) {
                const expectedUtf8 = Buffer.from(
                    JSON.stringify({ jsonrpc: "2.0", id, result: baselineResult }),
                    "utf8",
                );
                const res = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                        "accept-encoding": "gzip;q=0.8, deflate",
                    },
                    payload: { jsonrpc: "2.0", id, method: "tools/list" },
                });
                expect(res.statusCode).toBe(200);
                expect(res.headers["content-encoding"]).toBe("gzip");
                expect(String(res.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
                // RFC 1952 magic header check
                expect(res.rawPayload[0]).toBe(0x1f);
                expect(res.rawPayload[1]).toBe(0x8b);
                expect(res.rawPayload[2]).toBe(0x08);
                const decompressed = gunzipSync(res.rawPayload);
                expect(Buffer.compare(decompressed, expectedUtf8)).toBe(0);
            }
            // Warm path must perform ZERO zlib compression calls!
            expect(zlibCounters.gzipSyncCalls).toBe(0);
            expect(zlibCounters.deflateRawSyncCalls).toBe(0);
            expect(zlibCounters.deflateSyncCalls).toBe(0);

            // Explicit q=0 or identity must receive uncompressed byte-exact payload without Content-Encoding.
            for (const header of ["identity", "gzip;q=0", "br;q=0, gzip;q=0.000"]) {
                const res = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                        "accept-encoding": header,
                    },
                    payload: { jsonrpc: "2.0", id: "no-gzip", method: "tools/list" },
                });
                expect(res.statusCode).toBe(200);
                expect(res.headers["content-encoding"]).toBeUndefined();
                expect(String(res.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
                expect((res.json() as { id: string; result: { tools: unknown[] } }).result.tools.length).toBe(baselineTools.length);
            }
        } finally {
            await app.close();
        }
    }, 120_000);

    it("resolves cold tools/call in O(1) without calling PublicActionIdSchema.safeParse across all bindings", async () => {
        vi.resetModules();
        const actionSpecsMod = await import("@happier-dev/protocol/actions/actionSpecs");
        const publicIdSpy = vi.spyOn(actionSpecsMod.PublicActionIdSchema, "safeParse");
        const { registerRemoteMcpRoutes: registerFresh } = await import("./registerRemoteMcpRoutes");
        const app = createMinimalAuthedApp();
        registerFresh(app);
        await app.ready();
        publicIdSpy.mockClear();

        try {
            const res = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: "nonexistent_tool_w50c", arguments: {} },
                },
            });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toMatchObject({ jsonrpc: "2.0", id: 1, error: { code: -32602 } });
            // Cold tools/call must NOT iterate & safeParse all 1,300+ bindings!
            expect(publicIdSpy).toHaveBeenCalledTimes(0);
        } finally {
            publicIdSpy.mockRestore();
            await app.close();
        }
    }, 60_000);
});
